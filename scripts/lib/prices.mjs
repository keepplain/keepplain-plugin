// Generated from the site's config/model-prices.snapshot.json (`php artisan pricing:snapshot`) by `npm run plugin:sync`.
// Do not edit here: the table lives on the site. This hash of everything below changes only with a new sync.
// sha256:83d761990c498a7dac340a1e35962892491320e59357b0442cde71aa92024c3d

/** The site's model price table (GET /api/v1/pricing's body) as of 2026-12-01T16:00:19Z: dollars per million tokens. */
export const PRICES = {
    "version": "2026-12-01T16:00:19Z",
    "unit": "usd_per_million_tokens",
    "source": "model_prices",
    "models": {
        "claude-fable-5": {
            "input": 10,
            "output": 50,
            "cache_read": 1,
            "cache_write_5m": 12.5,
            "cache_write_1h": 20,
            "long": null,
            "fast": null
        },
        "claude-fable-5-1": {
            "input": 10,
            "output": 50,
            "cache_read": 0.25,
            "cache_write_5m": 12.5,
            "cache_write_1h": 20,
            "long": null,
            "fast": null
        },
        "claude-fable-5-2": {
            "input": 8,
            "output": 40,
            "cache_read": 0.2,
            "cache_write_5m": 10,
            "cache_write_1h": 16,
            "long": null,
            "fast": {
                "input": 16,
                "output": 80
            }
        },
        "claude-haiku-4": {
            "input": 1,
            "output": 5,
            "cache_read": 0.1,
            "cache_write_5m": 1.25,
            "cache_write_1h": 2,
            "long": null,
            "fast": null
        },
        "claude-haiku-5-5": {
            "input": 0.1,
            "output": 0.5,
            "cache_read": 0.01,
            "cache_write_5m": 0.125,
            "cache_write_1h": 0.2,
            "long": {
                "above": 100000,
                "input": 0.5,
                "output": 2.5,
                "cache_read": 0.05,
                "cache_write_5m": 0.625,
                "cache_write_1h": 1
            },
            "fast": null
        },
        "claude-mythos-5": {
            "input": 10,
            "output": 50,
            "cache_read": 1,
            "cache_write_5m": 12.5,
            "cache_write_1h": 20,
            "long": null,
            "fast": null
        },
        "claude-mythos-5-1": {
            "input": 10,
            "output": 50,
            "cache_read": 0.25,
            "cache_write_5m": 12.5,
            "cache_write_1h": 20,
            "long": null,
            "fast": null
        },
        "claude-mythos-5-2": {
            "input": 8,
            "output": 40,
            "cache_read": 0.2,
            "cache_write_5m": 10,
            "cache_write_1h": 16,
            "long": null,
            "fast": {
                "input": 16,
                "output": 80
            }
        },
        "claude-opus-4": {
            "input": 5,
            "output": 25,
            "cache_read": 0.5,
            "cache_write_5m": 6.25,
            "cache_write_1h": 10,
            "long": null,
            "fast": null
        },
        "claude-opus-5": {
            "input": 5,
            "output": 25,
            "cache_read": 0.5,
            "cache_write_5m": 6.25,
            "cache_write_1h": 10,
            "long": null,
            "fast": {
                "input": 10,
                "output": 50
            }
        },
        "claude-opus-5-5": {
            "input": 4,
            "output": 20,
            "cache_read": 0.2,
            "cache_write_5m": 5,
            "cache_write_1h": 8,
            "long": null,
            "fast": {
                "input": 8,
                "output": 40
            }
        },
        "claude-sonnet-4": {
            "input": 3,
            "output": 15,
            "cache_read": 0.3,
            "cache_write_5m": 3.75,
            "cache_write_1h": 6,
            "long": null,
            "fast": null
        },
        "claude-sonnet-5": {
            "input": 2,
            "output": 10,
            "cache_read": 0.2,
            "cache_write_5m": 2.5,
            "cache_write_1h": 4,
            "long": null,
            "fast": null
        },
        "claude-sonnet-5-5": {
            "input": 2,
            "output": 10,
            "cache_read": 0.1,
            "cache_write_5m": 2.5,
            "cache_write_1h": 4,
            "long": null,
            "fast": null
        },
        "gpt-5": {
            "input": 1.25,
            "output": 10,
            "cache_read": 0.125,
            "cache_write_5m": null,
            "cache_write_1h": null,
            "long": null,
            "fast": null
        },
        "gpt-5-1": {
            "input": 1.25,
            "output": 10,
            "cache_read": 0.125,
            "cache_write_5m": null,
            "cache_write_1h": null,
            "long": null,
            "fast": null
        },
        "gpt-5-1-codex-mini": {
            "input": 0.25,
            "output": 2,
            "cache_read": 0.025,
            "cache_write_5m": null,
            "cache_write_1h": null,
            "long": null,
            "fast": null
        },
        "gpt-5-2": {
            "input": 1.75,
            "output": 14,
            "cache_read": 0.175,
            "cache_write_5m": null,
            "cache_write_1h": null,
            "long": null,
            "fast": null
        },
        "gpt-5-3-codex": {
            "input": 1.75,
            "output": 14,
            "cache_read": 0.175,
            "cache_write_5m": null,
            "cache_write_1h": null,
            "long": null,
            "fast": null
        },
        "gpt-5-4": {
            "input": 2.5,
            "output": 15,
            "cache_read": 0.25,
            "cache_write_5m": null,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 5,
                "output": 22.5,
                "cache_read": 0.5,
                "cache_write_5m": null,
                "cache_write_1h": null
            },
            "fast": null
        },
        "gpt-5-5": {
            "input": 5,
            "output": 30,
            "cache_read": 0.5,
            "cache_write_5m": null,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 10,
                "output": 45,
                "cache_read": 1,
                "cache_write_5m": null,
                "cache_write_1h": null
            },
            "fast": null
        },
        "gpt-5-6-luna": {
            "input": 0.2,
            "output": 1.2,
            "cache_read": 0.02,
            "cache_write_5m": 0.25,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 0.4,
                "output": 1.8,
                "cache_read": 0.04,
                "cache_write_5m": 0.5,
                "cache_write_1h": null
            },
            "fast": null
        },
        "gpt-5-6-sol": {
            "input": 4,
            "output": 20,
            "cache_read": 0.4,
            "cache_write_5m": 5,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 8,
                "output": 30,
                "cache_read": 0.8,
                "cache_write_5m": 10,
                "cache_write_1h": null
            },
            "fast": null
        },
        "gpt-5-6-terra": {
            "input": 2,
            "output": 12,
            "cache_read": 0.2,
            "cache_write_5m": 2.5,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 4,
                "output": 18,
                "cache_read": 0.4,
                "cache_write_5m": 5,
                "cache_write_1h": null
            },
            "fast": null
        },
        "gpt-5-mini": {
            "input": 0.25,
            "output": 2,
            "cache_read": 0.025,
            "cache_write_5m": null,
            "cache_write_1h": null,
            "long": null,
            "fast": null
        },
        "gpt-6-1-sol": {
            "input": 2,
            "output": 10,
            "cache_read": 0.1,
            "cache_write_5m": 2.5,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 4,
                "output": 15,
                "cache_read": 0.2,
                "cache_write_5m": 5,
                "cache_write_1h": null
            },
            "fast": null
        },
        "gpt-6-1-terra": {
            "input": 1,
            "output": 5,
            "cache_read": 0.05,
            "cache_write_5m": 1.25,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 2,
                "output": 7.5,
                "cache_read": 0.1,
                "cache_write_5m": 2.5,
                "cache_write_1h": null
            },
            "fast": null
        },
        "gpt-6-astra": {
            "input": 10,
            "output": 50,
            "cache_read": 1,
            "cache_write_5m": 12.5,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 20,
                "output": 75,
                "cache_read": 2,
                "cache_write_5m": 25,
                "cache_write_1h": null
            },
            "fast": null
        },
        "gpt-6-luna": {
            "input": 0.1,
            "output": 0.5,
            "cache_read": 0.01,
            "cache_write_5m": 0.125,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 0.2,
                "output": 0.75,
                "cache_read": 0.02,
                "cache_write_5m": 0.25,
                "cache_write_1h": null
            },
            "fast": null
        },
        "gpt-6-sol": {
            "input": 2,
            "output": 10,
            "cache_read": 0.2,
            "cache_write_5m": 2.5,
            "cache_write_1h": null,
            "long": {
                "above": 272000,
                "input": 4,
                "output": 15,
                "cache_read": 0.4,
                "cache_write_5m": 5,
                "cache_write_1h": null
            },
            "fast": null
        }
    }
};
