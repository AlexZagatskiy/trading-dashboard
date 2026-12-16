use serde::Serialize;

use crate::generator::MarketUpdate;

const MAX_SAFE_VOLUME: u64 = (1 << 53) - 1;

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstrumentMetrics {
    pub instrument: &'static str,
    pub last_price_cents: Option<u32>,
    pub spread_cents: Option<u32>,
    pub volume: u64,
    pub vwap_cents: Option<f64>,
    pub imbalance: Option<f64>,
}

#[derive(Default)]
pub(crate) struct Accumulator {
    volume: u64,
    // At most MAX_SAFE_VOLUME times the maximum trade price, well within u128.
    notional_cents: u128,
    latest: Option<MarketUpdate>,
}

impl Accumulator {
    pub fn record(&mut self, update: MarketUpdate) -> Result<(), &'static str> {
        let quantity = u64::from(update.trade_quantity);
        self.volume = self
            .volume
            .checked_add(quantity)
            .filter(|&volume| volume <= MAX_SAFE_VOLUME)
            .ok_or("Cumulative volume exceeds JavaScript's safe integer limit.")?;
        self.notional_cents += u128::from(update.price_cents) * u128::from(quantity);
        self.latest = Some(update);
        Ok(())
    }

    pub fn snapshot(&self, instrument: &'static str) -> InstrumentMetrics {
        let latest = self.latest.as_ref();
        InstrumentMetrics {
            instrument,
            last_price_cents: latest.map(|trade| trade.price_cents),
            spread_cents: latest.map(|trade| trade.ask_cents - trade.bid_cents),
            volume: self.volume,
            vwap_cents: (self.volume > 0).then(|| self.notional_cents as f64 / self.volume as f64),
            imbalance: latest.and_then(|trade| {
                let bid = i64::from(trade.bid_quantity);
                let ask = i64::from(trade.ask_quantity);
                (bid + ask > 0).then(|| (bid - ask) as f64 / (bid + ask) as f64)
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trade(price: u32, quantity: u32, bid_size: u32, ask_size: u32) -> MarketUpdate {
        MarketUpdate {
            instrument: "ALTO",
            price_cents: price,
            trade_quantity: quantity,
            bid_cents: price - 4,
            ask_cents: price,
            bid_quantity: bid_size,
            ask_quantity: ask_size,
        }
    }

    #[test]
    fn empty_instrument_has_zero_volume_and_unavailable_metrics() {
        assert_eq!(
            Accumulator::default().snapshot("ALTO"),
            InstrumentMetrics {
                instrument: "ALTO",
                last_price_cents: None,
                spread_cents: None,
                volume: 0,
                vwap_cents: None,
                imbalance: None,
            }
        );
    }

    #[test]
    fn matches_the_worked_example() {
        let mut accumulator = Accumulator::default();
        let mut first = trade(10_000, 10, 100, 900);
        first.bid_cents = 9_998;
        accumulator.record(first).unwrap();
        accumulator.record(trade(10_200, 30, 600, 400)).unwrap();
        assert_eq!(accumulator.notional_cents, 406_000);
        assert_eq!(
            accumulator.snapshot("ALTO"),
            InstrumentMetrics {
                instrument: "ALTO",
                last_price_cents: Some(10_200),
                spread_cents: Some(4),
                volume: 40,
                vwap_cents: Some(10_150.0),
                imbalance: Some(0.20),
            }
        );
    }

    #[test]
    fn retains_fractional_cents_and_uses_only_the_latest_book() {
        let mut accumulator = Accumulator::default();
        accumulator.record(trade(10_000, 1, 200, 600)).unwrap();
        assert_eq!(accumulator.snapshot("ALTO").imbalance, Some(-0.5));
        for (bid, ask, imbalance) in [
            (100, 0, Some(1.0)),
            (0, 100, Some(-1.0)),
            (5, 5, Some(0.0)),
            (0, 0, None),
        ] {
            accumulator.record(trade(10_001, 1, bid, ask)).unwrap();
            assert_eq!(accumulator.snapshot("ALTO").imbalance, imbalance);
        }
        let metrics = accumulator.snapshot("ALTO");
        assert_eq!(metrics.volume, 5);
        assert_eq!(metrics.vwap_cents, Some(10_000.8));
    }

    #[test]
    fn rejects_unsafe_volume_before_changing_the_accumulator() {
        let mut accumulator = Accumulator {
            volume: MAX_SAFE_VOLUME - 1,
            notional_cents: u128::from(MAX_SAFE_VOLUME - 1) * 100_005,
            latest: None,
        };
        accumulator.record(trade(100_005, 1, 1, 0)).unwrap();
        let before = accumulator.snapshot("ALTO");
        assert_eq!(before.volume, MAX_SAFE_VOLUME);
        assert!(accumulator.record(trade(10_001, 1, 0, 1)).is_err());
        assert_eq!(accumulator.snapshot("ALTO"), before);
    }
}
