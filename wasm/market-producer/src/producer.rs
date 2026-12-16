use crate::{
    generator::{Generator, MarketUpdate},
    metrics::{Accumulator, InstrumentMetrics},
};

const MAX_INSTRUMENTS: u32 = 50;
const MAX_BATCH_SIZE: u32 = 1_000;

pub(crate) struct Producer {
    generator: Generator,
    accumulators: Vec<Accumulator>,
}

impl Producer {
    pub fn new(instrument_count: u32, seed: u64) -> Result<Self, &'static str> {
        if !(1..=MAX_INSTRUMENTS).contains(&instrument_count) {
            return Err("Instrument count must be between 1 and 50.");
        }
        let generator = Generator::new(instrument_count as usize, seed);
        let accumulators = generator
            .symbols()
            .map(|_| Accumulator::default())
            .collect();
        Ok(Self {
            generator,
            accumulators,
        })
    }

    /// Advances the simulation and RNG without recording trades in the accumulators.
    pub fn generate_batch(&mut self, size: u32) -> Result<Vec<MarketUpdate>, &'static str> {
        validate_batch_size(size)?;
        Ok((0..size).map(|_| self.generator.next_update().1).collect())
    }

    pub fn generate_and_accumulate(&mut self, size: u32) -> Result<(), &'static str> {
        validate_batch_size(size)?;
        for _ in 0..size {
            let (index, update) = self.generator.next_update();
            // The caller must retire this run on error. Earlier trades may have been recorded.
            self.accumulators[index].record(update)?;
        }
        Ok(())
    }

    pub fn metrics(&self) -> Vec<InstrumentMetrics> {
        self.generator
            .symbols()
            .zip(&self.accumulators)
            .map(|(symbol, accumulator)| accumulator.snapshot(symbol))
            .collect()
    }
}

fn validate_batch_size(size: u32) -> Result<(), &'static str> {
    if (1..=MAX_BATCH_SIZE).contains(&size) {
        Ok(())
    } else {
        Err("Batch size must be between 1 and 1000.")
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{HashMap, HashSet};

    use super::*;
    use crate::generator::MAX_MOVE_CENTS;

    #[test]
    fn generates_valid_updates_at_all_configuration_boundaries() {
        for count in [1, 5, 50] {
            let mut producer = Producer::new(count, 7).unwrap();
            let metrics = producer.metrics();
            let configured: HashSet<_> = metrics.iter().map(|row| row.instrument).collect();
            assert_eq!(metrics.len(), count as usize);
            assert_eq!(configured.len(), count as usize);
            for size in [1, 100, 1_000] {
                let updates = producer.generate_batch(size).unwrap();
                assert_eq!(updates.len(), size as usize);
                for trade in updates {
                    assert!(configured.contains(trade.instrument));
                    assert!(trade.bid_cents >= 95);
                    assert!(trade.ask_cents <= 100_005);
                    assert!(trade.bid_cents < trade.ask_cents);
                    assert!([trade.bid_cents, trade.ask_cents].contains(&trade.price_cents));
                    assert!((1..=500).contains(&trade.trade_quantity));
                    assert!(trade.bid_quantity <= 2_000);
                    assert!(trade.ask_quantity <= 2_000);
                }
            }
        }
    }

    #[test]
    fn repeats_the_same_seed_and_evolves_each_instrument_across_batches() {
        let mut producer = Producer::new(5, 42).unwrap();
        let first = producer.generate_batch(500).unwrap();
        let second = producer.generate_batch(500).unwrap();
        assert_ne!(first, second);
        let sequence: Vec<_> = first.into_iter().chain(second).collect();
        assert_eq!(
            sequence,
            Producer::new(5, 42).unwrap().generate_batch(1_000).unwrap()
        );
        assert_ne!(
            sequence,
            Producer::new(5, 43).unwrap().generate_batch(1_000).unwrap()
        );

        let mut mids = HashMap::new();
        let mut moved = false;
        for update in sequence {
            let mid = ((update.bid_cents + update.ask_cents) / 2) as i32;
            if let Some(previous) = mids.insert(update.instrument, mid) {
                let movement: i32 = mid - previous;
                assert!(movement.abs() <= MAX_MOVE_CENTS);
                moved |= movement != 0;
            } else {
                assert!((2_488..=25_012).contains(&mid));
            }
        }
        assert!(moved);
    }

    #[test]
    fn rejects_invalid_arguments_without_advancing_the_generator() {
        for count in [0, 51, u32::MAX] {
            assert!(Producer::new(count, 0).is_err());
        }
        let mut producer = Producer::new(5, 15).unwrap();
        for size in [0, 1_001, u32::MAX] {
            assert!(producer.generate_batch(size).is_err());
            assert!(producer.generate_and_accumulate(size).is_err());
        }
        assert_eq!(
            producer.generate_batch(9).unwrap(),
            Producer::new(5, 15).unwrap().generate_batch(9).unwrap()
        );
    }

    #[test]
    fn accumulates_each_trade_once_in_stable_instrument_order() {
        let mut production = Producer::new(50, 12).unwrap();
        let mut raw = Producer::new(50, 12).unwrap();
        let initial = raw.metrics();
        let mut trades = Vec::new();
        for size in [1, 1_000, 7] {
            trades.extend(raw.generate_batch(size).unwrap());
            production.generate_and_accumulate(size).unwrap();

            let snapshot = production.metrics();
            assert_eq!(snapshot, production.metrics());
            for (row, empty) in snapshot.iter().zip(&initial) {
                assert_eq!(row.instrument, empty.instrument);
                let own_trades: Vec<_> = trades
                    .iter()
                    .filter(|trade| trade.instrument == row.instrument)
                    .collect();
                let volume: u64 = own_trades
                    .iter()
                    .map(|trade| u64::from(trade.trade_quantity))
                    .sum();
                assert_eq!(row.volume, volume);
                if let Some(latest) = own_trades.last() {
                    let notional: u64 = own_trades
                        .iter()
                        .map(|trade| u64::from(trade.price_cents) * u64::from(trade.trade_quantity))
                        .sum();
                    assert_eq!(row.last_price_cents, Some(latest.price_cents));
                    assert_eq!(row.spread_cents, Some(latest.ask_cents - latest.bid_cents));
                    assert_eq!(row.vwap_cents, Some(notional as f64 / volume as f64));
                } else {
                    assert_eq!(row, empty);
                }
            }
        }
        assert_eq!(raw.metrics(), initial);
        assert_eq!(Producer::new(50, 12).unwrap().metrics(), initial);
        assert_eq!(
            production.generate_batch(10).unwrap(),
            raw.generate_batch(10).unwrap()
        );
    }

    #[test]
    fn raw_trades_advance_market_state_without_entering_the_totals() {
        let mut mixed = Producer::new(1, 1).unwrap();
        let mut raw = Producer::new(1, 1).unwrap();
        mixed.generate_batch(7).unwrap();
        mixed.generate_and_accumulate(3).unwrap();
        assert_eq!(
            mixed.metrics()[0].volume,
            raw.generate_batch(10).unwrap()[7..]
                .iter()
                .map(|trade| u64::from(trade.trade_quantity))
                .sum::<u64>()
        );
    }
}
