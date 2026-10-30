# Regional environment

`createRegions()` initializes five persistent regional chunks. `EnvironmentEngine`
then proposes every change through the shared state resolver. Its handler uses one
central scheduler task per region; restored tasks retain their due times and RNG
streams. The public `startStorm()` method advances previous conditions before
applying an external storm and notifying dependent systems.

Units: world time is integer minutes from 2026-09-01 00:00; temperature is °C,
wind m/s, precipitation mm/hour. Humidity, cloud cover, soil moisture, vegetation,
flood severity and fire intensity are fractions from 0 to 1. Wildlife populations
are fractional aggregates to preserve small changes over short update intervals.

The calendar uses Gregorian dates, meteorological seasons and solar daylight at
39.6°N. Solar hours do not jump for daylight-saving time. `daylight` is relative
illumination 0–1; `dayLength`, `sunrise` and `sunset` are hours. Seasonal targets
change continuously even at a season boundary.

The atmospheric model is correlated regional noise with Atlantic moderation,
diurnal temperatures, seasonal storm probability and finite storm durations.
Precipitation, tide and wind drive simplified flooding; temperature, sunlight and
wind affect soil evaporation. Vegetation and aggregate fauna respond to habitat,
seasons, flooding and existing fires. Active hazards request intervals of 5–20
minutes; settled conditions allow up to 240 minutes. Predicted storm endings
always shorten the horizon.

This is an intentionally small ecological model. It does not simulate atmospheric
fluid dynamics, snow accumulation, river routing, coastal erosion, ignition,
inter-region fire spread, individual animals or physical animal navigation.
