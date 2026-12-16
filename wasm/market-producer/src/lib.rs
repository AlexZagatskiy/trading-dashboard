mod producer;

use producer::Producer;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct MarketProducer {
    producer: Producer,
}

#[wasm_bindgen]
impl MarketProducer {
    #[wasm_bindgen(constructor)]
    pub fn new(instrument_count: u32) -> Result<Self, JsValue> {
        Producer::new(instrument_count)
            .map(|producer| Self { producer })
            .map_err(JsValue::from_str)
    }

    #[wasm_bindgen(js_name = generateBatch)]
    pub fn generate_batch(&mut self, size: u32) -> Result<JsValue, JsValue> {
        Ok(serde_wasm_bindgen::to_value(
            &self.producer.generate_batch(size),
        )?)
    }
}
