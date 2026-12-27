/** Offline USD reference, off-peak rates from release 20261226-084155. */
export const referenceRates = [
  {
    "model": "deepseek-flash",
    "currency": "USD",
    "effectiveFrom": "2026-08-17",
    "perMillion": {
      "inputTokens": 0.15,
      "cacheReadTokens": 0.003,
      "cacheWriteTokens": 0.15,
      "outputTokens": 0.6
    }
  },
  {
    "model": "deepseek-v4-pro",
    "currency": "USD",
    "effectiveFrom": "2026-08-17",
    "perMillion": {
      "inputTokens": 0.66,
      "cacheReadTokens": 0.022,
      "cacheWriteTokens": 0.66,
      "outputTokens": 1.98
    }
  }
]
