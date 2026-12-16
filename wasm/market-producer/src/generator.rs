use serde::Serialize;

const SYMBOLS: &str = include_str!("instruments.txt");
const MIN_MID_CENTS: i32 = 100;
const MAX_MID_CENTS: i32 = 100_000;
pub(crate) const MAX_MOVE_CENTS: i32 = 12;

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MarketUpdate {
    pub instrument: &'static str,
    pub price_cents: u32,
    pub trade_quantity: u32,
    pub bid_cents: u32,
    pub ask_cents: u32,
    pub bid_quantity: u32,
    pub ask_quantity: u32,
}

pub(crate) struct Generator {
    instruments: Vec<Instrument>,
    rng: SplitMix64,
}

struct Instrument {
    symbol: &'static str,
    mid_cents: i32,
}

impl Generator {
    pub fn new(instrument_count: usize, seed: u64) -> Self {
        let mut rng = SplitMix64(seed);
        let instruments = SYMBOLS
            .lines()
            .take(instrument_count)
            .map(|symbol| Instrument {
                symbol,
                mid_cents: 2_500 + rng.below(22_501) as i32,
            })
            .collect();
        Self { instruments, rng }
    }

    pub fn symbols(&self) -> impl Iterator<Item = &'static str> + '_ {
        self.instruments.iter().map(|instrument| instrument.symbol)
    }

    pub fn next_update(&mut self) -> (usize, MarketUpdate) {
        let index = self.rng.below(self.instruments.len() as u32) as usize;
        let instrument = &mut self.instruments[index];
        let movement = self.rng.below((2 * MAX_MOVE_CENTS + 1) as u32) as i32 - MAX_MOVE_CENTS;
        instrument.mid_cents =
            (instrument.mid_cents + movement).clamp(MIN_MID_CENTS, MAX_MID_CENTS);

        let half_spread = 1 + self.rng.below(5);
        let bid_cents = instrument.mid_cents as u32 - half_spread;
        let ask_cents = instrument.mid_cents as u32 + half_spread;
        let price_cents = if self.rng.below(2) == 0 {
            bid_cents
        } else {
            ask_cents
        };
        (
            index,
            MarketUpdate {
                instrument: instrument.symbol,
                price_cents,
                trade_quantity: 1 + self.rng.below(500),
                bid_cents,
                ask_cents,
                bid_quantity: self.rng.below(2_001),
                ask_quantity: self.rng.below(2_001),
            },
        )
    }
}

// SplitMix64 accepts any seed. Wrapping arithmetic is part of the PRNG algorithm.
struct SplitMix64(u64);

impl SplitMix64 {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut value = self.0;
        value = (value ^ (value >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        value ^ (value >> 31)
    }

    fn below(&mut self, bound: u32) -> u32 {
        let bound = u64::from(bound);
        // Reject the short part of the range to avoid modulo bias.
        let threshold = bound.wrapping_neg() % bound;
        loop {
            let value = self.next();
            if value >= threshold {
                return (value % bound) as u32;
            }
        }
    }
}
