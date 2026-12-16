use serde::Serialize;

const SYMBOLS: &str = include_str!("../../../src/app/core/models/mock-instruments.txt");

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MarketUpdate {
    instrument: &'static str,
    price_cents: u32,
    trade_quantity: u32,
    bid_cents: u32,
    ask_cents: u32,
    bid_quantity: u32,
    ask_quantity: u32,
}

pub(crate) struct Producer {
    instruments: Vec<&'static str>,
    next_instrument: u32,
    tick: u32,
}

impl Producer {
    pub(crate) fn new(instrument_count: u32) -> Result<Self, &'static str> {
        if !(1..=SYMBOLS.lines().count() as u32).contains(&instrument_count) {
            return Err("Instrument count must fit the available catalog.");
        }

        Ok(Self {
            instruments: SYMBOLS.lines().take(instrument_count as usize).collect(),
            next_instrument: 0,
            tick: 0,
        })
    }

    pub(crate) fn generate_batch(&mut self, size: u32) -> Vec<MarketUpdate> {
        let mut updates = Vec::with_capacity(size as usize);
        for _ in 0..size {
            let instrument = self.next_instrument;
            let tick = self.tick;
            let bid_cents = 10_000 + instrument * 1_000 + tick % 997;
            let ask_cents = bid_cents + 2;
            let price_cents = if tick.is_multiple_of(2) {
                bid_cents
            } else {
                ask_cents
            };

            updates.push(MarketUpdate {
                instrument: self.instruments[instrument as usize],
                price_cents,
                trade_quantity: 1 + tick % 50,
                bid_cents,
                ask_cents,
                bid_quantity: tick % 31,
                ask_quantity: (tick % 47 + 11) % 47,
            });

            self.next_instrument = (instrument + 1) % self.instruments.len() as u32;
            self.tick = tick.wrapping_add(1);
        }
        updates
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_requested_batch_size_including_zero() {
        let mut producer = Producer::new(5).unwrap();
        for size in [0, 1, 100] {
            assert_eq!(producer.generate_batch(size).len(), size as usize);
        }
    }

    #[test]
    fn successive_batches_continue_the_deterministic_sequence() {
        let mut producer = Producer::new(5).unwrap();
        let first = producer.generate_batch(7);
        let second = producer.generate_batch(7);

        assert_ne!(first, second);
        assert_eq!(
            Producer::new(5).unwrap().generate_batch(14),
            first.into_iter().chain(second).collect::<Vec<_>>()
        );
    }

    #[test]
    fn rejects_invalid_instrument_counts() {
        let catalog_size = SYMBOLS.lines().count() as u32;
        for count in [0, catalog_size + 1, u32::MAX] {
            assert!(Producer::new(count).is_err());
        }
        for count in [1, catalog_size] {
            assert!(Producer::new(count).is_ok());
        }
    }

    #[test]
    fn visits_each_catalog_instrument_when_configured_at_maximum() {
        let symbols: Vec<_> = SYMBOLS.lines().collect();
        let updates = Producer::new(symbols.len() as u32)
            .unwrap()
            .generate_batch(symbols.len() as u32);
        assert_eq!(
            updates
                .iter()
                .map(|update| update.instrument)
                .collect::<Vec<_>>(),
            symbols
        );
    }

    #[test]
    fn updates_use_configured_symbols_and_consistent_prices() {
        let mut producer = Producer::new(3).unwrap();
        for update in producer.generate_batch(100) {
            assert!(
                SYMBOLS
                    .lines()
                    .take(3)
                    .any(|symbol| symbol == update.instrument)
            );
            assert!(update.bid_cents > 0);
            assert!(update.bid_cents < update.ask_cents);
            assert!(
                update.price_cents == update.bid_cents || update.price_cents == update.ask_cents
            );
            assert!(update.trade_quantity > 0);
        }
    }
}
