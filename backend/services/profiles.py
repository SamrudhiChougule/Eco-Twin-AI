"""ASSUMED hourly profiles (24 values, repeated daily).

These are scenario parameters, not measurements. They exist so that
cost-aware and carbon-aware policies have something to react to.
"""
BASE_PRICE_PER_KWH = 0.10  # currency units / kWh (assumed)

# multiplier on the base price: cheap at night, expensive in the evening peak
PRICE_PROFILE = [0.7] * 6 + [1.0] * 11 + [1.5] * 5 + [1.0] * 2
# multiplier on the active emission factor: cleaner midday, dirtier evening
CARBON_PROFILE = [1.0] * 6 + [0.9] * 3 + [0.7] * 6 + [1.0] * 2 + [1.2] * 5 + [1.0] * 2

assert len(PRICE_PROFILE) == 24 and len(CARBON_PROFILE) == 24
