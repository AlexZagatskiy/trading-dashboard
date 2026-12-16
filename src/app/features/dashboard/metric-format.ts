const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const unavailable = '—';

export function formatCurrency(cents: number | null): string {
  return cents === null ? unavailable : currency.format(cents / 100);
}

export function formatVolume(volume: number | null): string {
  return volume === null ? unavailable : integer.format(volume);
}

export function formatImbalance(value: number | null) {
  if (value === null) {
    return { text: unavailable, direction: 'unavailable', description: 'Imbalance unavailable' };
  }

  const magnitude = decimal.format(Math.abs(value));
  if (magnitude === '0.00') {
    return { text: magnitude, direction: 'zero', description: 'Imbalance zero' };
  }

  const positive = value > 0;
  return {
    text: `${positive ? '+' : '−'}${magnitude}`,
    direction: positive ? 'positive' : 'negative',
    description: `Imbalance ${positive ? 'positive' : 'negative'} ${magnitude}`,
  };
}
