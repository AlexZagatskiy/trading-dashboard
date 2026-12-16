mod generator;
mod metrics;
mod producer;

use producer::Producer;
use serde::Serialize;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct MarketProducer {
    producer: Producer,
}

#[wasm_bindgen]
impl MarketProducer {
    #[wasm_bindgen(constructor)]
    pub fn new(instrument_count: f64, seed: u64) -> Result<Self, JsValue> {
        let count = integer_argument(instrument_count)?;
        Producer::new(count, seed)
            .map(|producer| Self { producer })
            .map_err(JsValue::from_str)
    }

    /// Advances market and RNG state without accumulating the returned trades.
    #[wasm_bindgen(js_name = generateBatch)]
    pub fn generate_batch(&mut self, size: f64) -> Result<JsValue, JsValue> {
        let updates = self
            .producer
            .generate_batch(integer_argument(size)?)
            .map_err(JsValue::from_str)?;
        Ok(serde_wasm_bindgen::to_value(&updates)?)
    }

    #[wasm_bindgen(js_name = generateAndAccumulate)]
    pub fn generate_and_accumulate(&mut self, size: f64) -> Result<(), JsValue> {
        self.producer
            .generate_and_accumulate(integer_argument(size)?)
            .map_err(JsValue::from_str)
    }

    #[wasm_bindgen(js_name = getMetrics)]
    pub fn get_metrics(&self) -> Result<JsValue, JsValue> {
        let serializer = serde_wasm_bindgen::Serializer::new().serialize_missing_as_null(true);
        Ok(self.producer.metrics().serialize(&serializer)?)
    }
}

// wasm-bindgen's u32 parameter would coerce or truncate invalid JS numbers at the boundary.
fn integer_argument(value: f64) -> Result<u32, &'static str> {
    if (0.0..=f64::from(u32::MAX)).contains(&value) && value.fract() == 0.0 {
        Ok(value as u32)
    } else {
        Err("Expected a finite nonnegative integer.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_numbers_that_would_be_coerced_by_a_u32_wasm_parameter() {
        for value in [f64::NAN, f64::INFINITY, -1.0, 1.5, 4_294_967_297.0] {
            assert!(integer_argument(value).is_err());
        }
        assert_eq!(integer_argument(1_000.0), Ok(1_000));
    }
}
