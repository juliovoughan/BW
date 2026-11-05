# Phase07 — CTS and computational cache observations

CTS remains an opt-in prototype. These reports distinguish action latency from total CPU, storage and memory. No general speedup is claimed.

Raw workers preserved: 874; measured: 724; repetition warmups: 150.
Canonical treatment/control comparisons: 675/675 exact (559/559 measured; repetition warmups reported separately). Original self-control rows: 199; mismatches: 0; missing controls: 0.

| Dataset | Runtime | Status | Passed raw workers | Measured | Recovered warmup objects |
| --- | --- | --- | ---: | ---: | ---: |
| candidate | 11189d4eea83 | PASSED | 648 | 540 | 648 |
| corrected | aa2463bf340b | INCOMPLETE | 172 | 136 | 0 |
| large | 11189d4eea83 | PASSED | 18 | 18 | 18 |
| horizon | 11189d4eea83 | PASSED | 36 | 30 | 36 |

Positive percentages below mean overhead relative to the original scheduler in the same repetition and workload. Each row stays in its own source/dataset; N=1 is a single observation.

| Dataset | NPCs | H | Wait ms | Mode | Intervention | N | CPU ms median | CPU overhead % median | Action p95 ms median | Action sum overhead % median | Reused intentions median | Bytes written median | RSS peak MiB median |
| --- | ---: | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| candidate | 100 | 1 | 0 | original | false | 5 | 381.34 | 0.00 | 158.73 | 0.00 | — | 0 | 106.03 |
| candidate | 100 | 1 | 0 | memory | false | 5 | 469.77 | 22.82 | 273.56 | 26.49 | 0 | 0 | 108.78 |
| candidate | 100 | 1 | 0 | turn | false | 5 | 459.73 | 24.04 | 291.24 | 26.79 | 0 | 0 | 109.05 |
| candidate | 100 | 1 | 0 | world | false | 5 | 466.72 | 19.29 | 172.34 | 8.32 | 0 | 0 | 109.53 |
| candidate | 100 | 1 | 0 | both | false | 5 | 440.69 | 16.65 | 205.57 | 15.88 | 0 | 0 | 111.40 |
| candidate | 100 | 1 | 0 | reopened | false | 5 | 468.20 | 26.33 | 209.56 | 12.86 | 0 | 0 | 107.10 |
| candidate | 100 | 1 | 0 | cleared | false | 5 | 481.65 | 16.95 | 196.67 | -2.17 | 0 | 0 | 108.09 |
| candidate | 100 | 1 | 0 | invalidated | true | 5 | 463.13 | 19.03 | 194.58 | 17.78 | 0 | 0 | 110.24 |
| candidate | 100 | 1 | 0 | original | true | 5 | 379.35 | 0.00 | 152.52 | 0.00 | — | 0 | 108.10 |
| candidate | 100 | 1 | 4 | original | false | 5 | 364.21 | 0.00 | 151.46 | 0.00 | — | 0 | 106.54 |
| candidate | 100 | 1 | 4 | memory | false | 5 | 436.34 | 22.40 | 162.24 | 25.66 | 1 | 0 | 108.64 |
| candidate | 100 | 1 | 4 | turn | false | 5 | 467.32 | 29.20 | 182.80 | 36.82 | 0 | 0 | 109.46 |
| candidate | 100 | 1 | 4 | world | false | 5 | 464.19 | 33.62 | 165.49 | 20.00 | 0 | 28412 | 108.89 |
| candidate | 100 | 1 | 4 | both | false | 5 | 473.95 | 32.27 | 159.07 | 20.05 | 0 | 25289 | 109.50 |
| candidate | 100 | 1 | 4 | reopened | false | 5 | 530.69 | 48.41 | 186.17 | 44.35 | 0 | 33945 | 109.70 |
| candidate | 100 | 1 | 4 | cleared | false | 5 | 475.90 | 35.48 | 194.97 | 27.98 | 0 | 0 | 109.14 |
| candidate | 100 | 1 | 4 | invalidated | true | 5 | 509.13 | 35.84 | 191.99 | 45.16 | 0 | 19808 | 108.00 |
| candidate | 100 | 1 | 4 | original | true | 5 | 373.95 | 0.00 | 127.07 | 0.00 | — | 0 | 107.04 |
| candidate | 100 | 1 | 16 | original | false | 5 | 391.68 | 0.00 | 208.66 | 0.00 | — | 0 | 110.30 |
| candidate | 100 | 1 | 16 | memory | false | 5 | 506.84 | 24.04 | 324.54 | 35.57 | 2 | 0 | 108.29 |
| candidate | 100 | 1 | 16 | turn | false | 5 | 521.38 | 27.84 | 303.03 | 52.60 | 1 | 1865 | 107.04 |
| candidate | 100 | 1 | 16 | world | false | 5 | 593.39 | 41.56 | 312.46 | 51.40 | 1 | 79094 | 106.37 |
| candidate | 100 | 1 | 16 | both | false | 5 | 566.44 | 43.68 | 362.42 | 62.26 | 0 | 109255 | 108.11 |
| candidate | 100 | 1 | 16 | reopened | false | 5 | 601.05 | 47.38 | 350.29 | 47.06 | 1 | 93498 | 108.20 |
| candidate | 100 | 1 | 16 | cleared | false | 5 | 528.86 | 28.48 | 316.95 | 39.59 | 0 | 0 | 105.38 |
| candidate | 100 | 1 | 16 | invalidated | true | 5 | 576.97 | 49.03 | 265.11 | -1.99 | 0 | 117305 | 108.69 |
| candidate | 100 | 1 | 16 | original | true | 5 | 379.10 | 0.00 | 217.92 | 0.00 | — | 0 | 107.01 |
| candidate | 100 | 1 | 64 | original | false | 5 | 382.44 | 0.00 | 196.61 | 0.00 | — | 0 | 107.47 |
| candidate | 100 | 1 | 64 | memory | false | 5 | 492.83 | 31.62 | 269.85 | 12.04 | 4 | 0 | 108.25 |
| candidate | 100 | 1 | 64 | turn | false | 5 | 611.54 | 44.23 | 249.22 | 48.55 | 1 | 14851 | 107.65 |
| candidate | 100 | 1 | 64 | world | false | 5 | 666.16 | 76.92 | 304.03 | 67.98 | 1 | 264972 | 109.43 |
| candidate | 100 | 1 | 64 | both | false | 5 | 638.54 | 70.32 | 233.30 | 12.34 | 1 | 341092 | 109.75 |
| candidate | 100 | 1 | 64 | reopened | false | 5 | 724.05 | 89.29 | 255.78 | 32.99 | 1 | 302467 | 110.55 |
| candidate | 100 | 1 | 64 | cleared | false | 5 | 553.21 | 37.94 | 244.60 | 63.71 | 0 | 0 | 107.29 |
| candidate | 100 | 1 | 64 | invalidated | true | 5 | 669.59 | 65.44 | 290.52 | 67.68 | 0 | 272238 | 109.32 |
| candidate | 100 | 1 | 64 | original | true | 5 | 404.86 | 0.00 | 244.67 | 0.00 | — | 0 | 110.93 |
| candidate | 300 | 1 | 0 | original | false | 5 | 996.49 | 0.00 | 595.71 | 0.00 | — | 0 | 143.83 |
| candidate | 300 | 1 | 0 | memory | false | 5 | 1168.30 | 19.23 | 885.40 | 26.57 | 0 | 0 | 146.29 |
| candidate | 300 | 1 | 0 | turn | false | 5 | 1190.21 | 23.55 | 800.93 | 32.26 | 0 | 0 | 147.21 |
| candidate | 300 | 1 | 0 | world | false | 5 | 1213.01 | 22.97 | 829.78 | 19.52 | 0 | 0 | 147.29 |
| candidate | 300 | 1 | 0 | both | false | 5 | 1217.25 | 18.14 | 849.67 | 9.88 | 0 | 0 | 147.28 |
| candidate | 300 | 1 | 0 | reopened | false | 5 | 1252.44 | 25.13 | 786.61 | 28.03 | 0 | 0 | 148.51 |
| candidate | 300 | 1 | 0 | cleared | false | 5 | 1216.81 | 22.21 | 942.80 | 26.26 | 0 | 0 | 147.83 |
| candidate | 300 | 1 | 0 | invalidated | true | 5 | 1198.23 | 19.08 | 782.71 | 7.16 | 0 | 0 | 147.49 |
| candidate | 300 | 1 | 0 | original | true | 5 | 1033.41 | 0.00 | 714.62 | 0.00 | — | 0 | 145.48 |
| candidate | 300 | 1 | 4 | original | false | 5 | 1016.74 | 0.00 | 425.82 | 0.00 | — | 0 | 145.30 |
| candidate | 300 | 1 | 4 | memory | false | 5 | 1155.23 | 18.06 | 860.46 | 17.82 | 0 | 0 | 147.46 |
| candidate | 300 | 1 | 4 | turn | false | 5 | 1194.84 | 22.85 | 691.57 | 63.79 | 0 | 0 | 147.89 |
| candidate | 300 | 1 | 4 | world | false | 5 | 1341.09 | 31.82 | 828.10 | 16.71 | 0 | 6158 | 148.82 |
| candidate | 300 | 1 | 4 | both | false | 5 | 1314.39 | 28.70 | 698.94 | 62.61 | 0 | 7878 | 148.38 |
| candidate | 300 | 1 | 4 | reopened | false | 5 | 1323.10 | 30.15 | 918.13 | 89.08 | 0 | 11819 | 146.91 |
| candidate | 300 | 1 | 4 | cleared | false | 5 | 1263.60 | 23.73 | 930.41 | 89.67 | 0 | 0 | 145.83 |
| candidate | 300 | 1 | 4 | invalidated | true | 5 | 1290.82 | 32.30 | 881.76 | 17.06 | 0 | 10188 | 148.25 |
| candidate | 300 | 1 | 4 | original | true | 5 | 1010.31 | 0.00 | 690.26 | 0.00 | — | 0 | 145.05 |
| candidate | 300 | 1 | 16 | original | false | 5 | 924.35 | 0.00 | 276.06 | 0.00 | — | 0 | 146.58 |
| candidate | 300 | 1 | 16 | memory | false | 5 | 1194.11 | 24.34 | 311.80 | 22.66 | 3 | 0 | 148.71 |
| candidate | 300 | 1 | 16 | turn | false | 5 | 1238.90 | 29.67 | 329.34 | 31.72 | 1 | 13051 | 150.09 |
| candidate | 300 | 1 | 16 | world | false | 5 | 1221.50 | 32.15 | 294.56 | 24.94 | 1 | 170069 | 147.47 |
| candidate | 300 | 1 | 16 | both | false | 5 | 1333.55 | 45.06 | 313.00 | 19.92 | 1 | 228829 | 148.04 |
| candidate | 300 | 1 | 16 | reopened | false | 5 | 1498.40 | 63.56 | 295.41 | 31.91 | 1 | 217100 | 151.05 |
| candidate | 300 | 1 | 16 | cleared | false | 5 | 1246.31 | 34.39 | 424.91 | 25.37 | 0 | 0 | 152.61 |
| candidate | 300 | 1 | 16 | invalidated | true | 5 | 1321.75 | 37.44 | 406.67 | 7.52 | 0 | 270280 | 149.78 |
| candidate | 300 | 1 | 16 | original | true | 5 | 975.93 | 0.00 | 302.87 | 0.00 | — | 0 | 145.30 |
| candidate | 300 | 1 | 64 | original | false | 5 | 1035.10 | 0.00 | 368.24 | 0.00 | — | 0 | 147.46 |
| candidate | 300 | 1 | 64 | memory | false | 5 | 1210.67 | 10.64 | 277.77 | 0.51 | 8 | 0 | 149.22 |
| candidate | 300 | 1 | 64 | turn | false | 5 | 1427.56 | 38.98 | 320.74 | -0.87 | 3 | 46174 | 148.95 |
| candidate | 300 | 1 | 64 | world | false | 5 | 1406.49 | 36.23 | 375.57 | 2.84 | 3 | 307531 | 151.25 |
| candidate | 300 | 1 | 64 | both | false | 5 | 1339.07 | 29.57 | 309.74 | -7.70 | 3 | 342833 | 151.98 |
| candidate | 300 | 1 | 64 | reopened | false | 5 | 1598.55 | 41.91 | 290.89 | -8.50 | 4 | 518766 | 152.48 |
| candidate | 300 | 1 | 64 | cleared | false | 5 | 1331.64 | 25.28 | 290.78 | -11.22 | 0 | 1050 | 151.09 |
| candidate | 300 | 1 | 64 | invalidated | true | 5 | 1353.46 | 32.16 | 274.35 | 15.34 | 3 | 345043 | 150.80 |
| candidate | 300 | 1 | 64 | original | true | 5 | 1037.46 | 0.00 | 209.73 | 0.00 | — | 0 | 146.44 |
| candidate | 1000 | 1 | 0 | original | false | 5 | 4007.18 | 0.00 | 1266.65 | 0.00 | — | 0 | 262.77 |
| candidate | 1000 | 1 | 0 | memory | false | 5 | 4487.63 | 10.42 | 1402.92 | 17.83 | 0 | 0 | 279.70 |
| candidate | 1000 | 1 | 0 | turn | false | 5 | 4519.98 | 10.81 | 1313.48 | 17.31 | 0 | 0 | 267.36 |
| candidate | 1000 | 1 | 0 | world | false | 5 | 4271.61 | 9.56 | 1363.86 | 14.34 | 0 | 0 | 269.79 |
| candidate | 1000 | 1 | 0 | both | false | 5 | 4321.91 | 11.11 | 1321.19 | 14.57 | 0 | 0 | 270.84 |
| candidate | 1000 | 1 | 0 | reopened | false | 5 | 4470.43 | 11.14 | 1286.32 | 12.37 | 0 | 0 | 281.68 |
| candidate | 1000 | 1 | 0 | cleared | false | 5 | 4494.47 | 5.67 | 1312.20 | 9.62 | 0 | 0 | 260.53 |
| candidate | 1000 | 1 | 0 | invalidated | true | 5 | 4349.10 | 14.49 | 1380.45 | 16.60 | 0 | 0 | 267.04 |
| candidate | 1000 | 1 | 0 | original | true | 5 | 3891.55 | 0.00 | 1235.22 | 0.00 | — | 0 | 278.20 |
| candidate | 1000 | 1 | 4 | original | false | 5 | 3702.57 | 0.00 | 1791.88 | 0.00 | — | 0 | 259.66 |
| candidate | 1000 | 1 | 4 | memory | false | 5 | 4086.74 | 7.38 | 1832.73 | 4.56 | 1 | 0 | 260.94 |
| candidate | 1000 | 1 | 4 | turn | false | 5 | 4375.42 | 18.17 | 1918.57 | 20.65 | 0 | 0 | 267.48 |
| candidate | 1000 | 1 | 4 | world | false | 5 | 4410.79 | 19.75 | 2200.12 | 41.56 | 0 | 8377 | 258.69 |
| candidate | 1000 | 1 | 4 | both | false | 5 | 4371.65 | 17.50 | 1953.34 | 32.28 | 0 | 2101 | 260.88 |
| candidate | 1000 | 1 | 4 | reopened | false | 5 | 4604.87 | 24.37 | 1984.27 | 24.15 | 0 | 8378 | 280.77 |
| candidate | 1000 | 1 | 4 | cleared | false | 5 | 4236.03 | 15.43 | 1897.61 | 19.96 | 0 | 0 | 259.63 |
| candidate | 1000 | 1 | 4 | invalidated | true | 5 | 4292.47 | 12.68 | 1792.84 | 13.62 | 0 | 12704 | 264.14 |
| candidate | 1000 | 1 | 4 | original | true | 5 | 3867.22 | 0.00 | 1966.20 | 0.00 | — | 0 | 253.76 |
| candidate | 1000 | 1 | 16 | original | false | 5 | 3770.48 | 0.00 | 1179.49 | 0.00 | — | 0 | 265.13 |
| candidate | 1000 | 1 | 16 | memory | false | 5 | 4428.97 | 18.32 | 1306.18 | 13.27 | 4 | 0 | 270.73 |
| candidate | 1000 | 1 | 16 | turn | false | 5 | 4561.47 | 15.07 | 1178.81 | 15.61 | 1 | 11314 | 258.04 |
| candidate | 1000 | 1 | 16 | world | false | 5 | 4471.68 | 15.23 | 1261.39 | 17.76 | 1 | 144027 | 263.10 |
| candidate | 1000 | 1 | 16 | both | false | 5 | 4496.99 | 11.17 | 1313.66 | 12.74 | 1 | 178526 | 261.13 |
| candidate | 1000 | 1 | 16 | reopened | false | 5 | 4690.18 | 22.27 | 1249.17 | 13.93 | 0 | 239480 | 279.73 |
| candidate | 1000 | 1 | 16 | cleared | false | 5 | 4542.91 | 10.35 | 1278.56 | 16.28 | 0 | 0 | 266.81 |
| candidate | 1000 | 1 | 16 | invalidated | true | 5 | 4413.20 | 14.84 | 1186.40 | 19.31 | 0 | 195247 | 271.59 |
| candidate | 1000 | 1 | 16 | original | true | 5 | 3872.99 | 0.00 | 1131.67 | 0.00 | — | 0 | 261.57 |
| candidate | 1000 | 1 | 64 | original | false | 5 | 3821.31 | 0.00 | 1097.17 | 0.00 | — | 0 | 257.77 |
| candidate | 1000 | 1 | 64 | memory | false | 5 | 4025.64 | 4.73 | 1085.66 | 5.34 | 8 | 0 | 263.02 |
| candidate | 1000 | 1 | 64 | turn | false | 5 | 4366.22 | 12.51 | 1141.69 | 12.76 | 5 | 80144 | 264.15 |
| candidate | 1000 | 1 | 64 | world | false | 5 | 4449.88 | 14.44 | 1147.18 | 13.07 | 5 | 267988 | 260.04 |
| candidate | 1000 | 1 | 64 | both | false | 5 | 4327.59 | 13.25 | 1143.47 | 11.62 | 6 | 347095 | 262.36 |
| candidate | 1000 | 1 | 64 | reopened | false | 5 | 4710.28 | 23.13 | 1152.59 | 7.72 | 4 | 610480 | 275.28 |
| candidate | 1000 | 1 | 64 | cleared | false | 5 | 4287.66 | 12.20 | 1108.98 | 10.37 | 0 | 35587 | 260.22 |
| candidate | 1000 | 1 | 64 | invalidated | true | 5 | 4522.15 | 23.71 | 1142.36 | 22.97 | 3 | 344684 | 260.05 |
| candidate | 1000 | 1 | 64 | original | true | 5 | 3655.35 | 0.00 | 1095.94 | 0.00 | — | 0 | 257.68 |
| corrected | 100 | 1 | 0 | original | false | 5 | 401.54 | 0.00 | 257.11 | 0.00 | — | 0 | 106.84 |
| corrected | 100 | 1 | 0 | memory | false | 5 | 422.57 | 6.34 | 285.77 | -7.76 | 0 | 0 | 107.13 |
| corrected | 100 | 1 | 0 | turn | false | 5 | 474.93 | 23.18 | 305.34 | 18.69 | 0 | 0 | 106.93 |
| corrected | 100 | 1 | 0 | world | false | 5 | 464.31 | 15.62 | 278.13 | -21.66 | 0 | 0 | 108.98 |
| corrected | 100 | 1 | 0 | both | false | 5 | 506.43 | 19.04 | 294.46 | 12.63 | 0 | 0 | 107.13 |
| corrected | 100 | 1 | 0 | reopened | false | 5 | 533.33 | 31.25 | 345.85 | 24.10 | 0 | 0 | 109.54 |
| corrected | 100 | 1 | 0 | cleared | false | 5 | 512.92 | 33.32 | 282.81 | -19.77 | 0 | 0 | 106.62 |
| corrected | 100 | 1 | 0 | invalidated | true | 5 | 477.17 | 14.41 | 311.04 | 43.90 | 0 | 0 | 107.75 |
| corrected | 100 | 1 | 0 | original | true | 5 | 417.05 | 0.00 | 221.23 | 0.00 | — | 0 | 107.59 |
| corrected | 100 | 1 | 4 | original | false | 5 | 413.37 | 0.00 | 279.43 | 0.00 | — | 0 | 107.52 |
| corrected | 100 | 1 | 4 | memory | false | 5 | 476.54 | 15.28 | 296.87 | 18.43 | 0 | 0 | 107.03 |
| corrected | 100 | 1 | 4 | turn | false | 5 | 456.09 | 12.18 | 294.18 | 7.67 | 0 | 0 | 108.10 |
| corrected | 100 | 1 | 4 | world | false | 5 | 475.63 | 18.92 | 313.46 | 23.72 | 0 | 2100 | 108.43 |
| corrected | 100 | 1 | 4 | both | false | 5 | 487.76 | 16.69 | 300.38 | 23.58 | 0 | 14219 | 108.95 |
| corrected | 100 | 1 | 4 | reopened | false | 5 | 507.96 | 23.94 | 310.73 | 22.65 | 0 | 2099 | 109.30 |
| corrected | 100 | 1 | 4 | cleared | false | 5 | 508.21 | 22.94 | 314.88 | 12.15 | 0 | 0 | 109.06 |
| corrected | 100 | 1 | 4 | invalidated | true | 5 | 477.23 | 20.87 | 321.21 | 9.76 | 0 | 5013 | 105.20 |
| corrected | 100 | 1 | 4 | original | true | 5 | 406.24 | 0.00 | 279.69 | 0.00 | — | 0 | 110.41 |
| corrected | 100 | 1 | 16 | original | false | 5 | 397.14 | 0.00 | 215.50 | 0.00 | — | 0 | 105.74 |
| corrected | 100 | 1 | 16 | memory | false | 5 | 527.61 | 28.22 | 289.99 | 16.17 | 1 | 0 | 110.11 |
| corrected | 100 | 1 | 16 | turn | false | 5 | 553.82 | 27.32 | 288.85 | 23.63 | 1 | 1878 | 108.89 |
| corrected | 100 | 1 | 16 | world | false | 5 | 570.19 | 39.89 | 303.27 | 11.49 | 1 | 68468 | 108.21 |
| corrected | 100 | 1 | 16 | both | false | 5 | 563.28 | 39.13 | 251.04 | 29.13 | 0 | 87945 | 108.61 |
| corrected | 100 | 1 | 16 | reopened | false | 5 | 587.73 | 43.00 | 290.65 | 21.66 | 1 | 115638 | 110.86 |
| corrected | 100 | 1 | 16 | cleared | false | 5 | 521.92 | 29.78 | 349.53 | 38.81 | 0 | 0 | 107.32 |
| corrected | 100 | 1 | 16 | invalidated | true | 5 | 558.03 | 36.78 | 293.72 | 18.58 | 0 | 76815 | 110.24 |
| corrected | 100 | 1 | 16 | original | true | 5 | 403.17 | 0.00 | 215.30 | 0.00 | — | 0 | 105.86 |
| corrected | 100 | 1 | 64 | original | false | 1 | 414.51 | 0.00 | 452.23 | 0.00 | — | 0 | 106.89 |
| large | 3000 | 1 | 0 | original | false | 1 | 17092.47 | 0.00 | 15954.53 | 0.00 | — | 0 | 462.94 |
| large | 3000 | 1 | 0 | memory | false | 1 | 17699.74 | 3.55 | 15412.80 | -14.31 | 0 | 0 | 480.98 |
| large | 3000 | 1 | 0 | turn | false | 1 | 18318.50 | 7.17 | 16023.08 | 2.69 | 0 | 0 | 481.43 |
| large | 3000 | 1 | 0 | world | false | 1 | 17798.79 | 4.13 | 15000.09 | -15.27 | 0 | 0 | 467.33 |
| large | 3000 | 1 | 0 | both | false | 1 | 17557.18 | 2.72 | 15946.51 | -15.60 | 0 | 0 | 469.29 |
| large | 3000 | 1 | 0 | reopened | false | 1 | 19806.33 | 15.88 | 18819.61 | 1.31 | 0 | 0 | 551.32 |
| large | 3000 | 1 | 0 | cleared | false | 1 | 20705.64 | 21.14 | 27373.77 | 35.14 | 0 | 0 | 543.60 |
| large | 3000 | 1 | 0 | invalidated | true | 1 | 18599.01 | -2.99 | 19390.25 | -25.49 | 0 | 0 | 474.34 |
| large | 3000 | 1 | 0 | original | true | 1 | 19172.74 | 0.00 | 31128.63 | 0.00 | — | 0 | 478.22 |
| large | 3000 | 1 | 16 | original | false | 1 | 17702.13 | 0.00 | 19173.23 | 0.00 | — | 0 | 475.30 |
| large | 3000 | 1 | 16 | memory | false | 1 | 18846.98 | 6.47 | 20427.38 | 6.13 | 2 | 0 | 537.97 |
| large | 3000 | 1 | 16 | turn | false | 1 | 19310.54 | 9.09 | 18188.61 | -1.12 | 0 | 0 | 556.26 |
| large | 3000 | 1 | 16 | world | false | 1 | 18761.58 | 5.98 | 23117.95 | 14.17 | 0 | 21988 | 484.05 |
| large | 3000 | 1 | 16 | both | false | 1 | 19360.52 | 9.37 | 23187.04 | 7.46 | 0 | 1050 | 539.21 |
| large | 3000 | 1 | 16 | reopened | false | 1 | 19857.91 | 12.18 | 17286.76 | -11.00 | 1 | 20109 | 552.88 |
| large | 3000 | 1 | 16 | cleared | false | 1 | 19159.54 | 8.23 | 18065.93 | 3.85 | 0 | 0 | 544.50 |
| large | 3000 | 1 | 16 | invalidated | true | 1 | 19056.92 | 10.66 | 15902.84 | -2.73 | 0 | 37292 | 523.94 |
| large | 3000 | 1 | 16 | original | true | 1 | 17221.48 | 0.00 | 17306.28 | 0.00 | — | 0 | 466.15 |
| horizon | 100 | 3 | 16 | original | false | 5 | 398.57 | 0.00 | 267.61 | 0.00 | — | 0 | 107.66 |
| horizon | 100 | 3 | 16 | memory | false | 5 | 458.32 | 17.00 | 277.88 | -3.88 | 1 | 0 | 108.50 |
| horizon | 100 | 3 | 16 | both | false | 5 | 566.57 | 38.15 | 317.79 | 28.83 | 0 | 97525 | 108.86 |
| horizon | 300 | 3 | 16 | original | false | 5 | 1016.83 | 0.00 | 792.60 | 0.00 | — | 0 | 144.98 |
| horizon | 300 | 3 | 16 | memory | false | 5 | 1156.04 | 7.23 | 969.08 | 8.34 | 1 | 0 | 146.90 |
| horizon | 300 | 3 | 16 | both | false | 5 | 1288.41 | 25.75 | 1050.91 | 24.56 | 0 | 64284 | 147.08 |

- All copied worker files and frozen parent snapshots retain their exact original bytes; SHA-256 and byte counts are recorded in a separate index.
- Statistics are grouped by dataset, runtime fingerprint, workload version, seed, population, horizon, wait budget, simulated duration, operation budget, mode and intervention. Sources are never pooled.
- Repetition identity is read from immutable worker filenames. Negative repetitions are warmups and excluded from all measured summaries. Internal per-process warmup remains separately preserved.
- Candidate phase07-cts-v2 parent aggregates replaced the internal warmup object with the repetition boolean. The original warmup object is recovered from copied raw workers, never invented or overwritten.
- Controls match the same repetition and all workload/configuration fields. The invalidated mode uses an original scheduler control with the same local intervention.
- Median is the central value, averaging the two central values for even N. Other quantiles use nearest rank; MAD, IQR, sample standard deviation, minima and maxima are retained. No outliers are discarded.
- Pooled turn latencies are descriptive across different logical instants, not independent repeated measurements. Worker p95 is coarse for four actions; repeated worker distributions are also reported.
- Total workload CPU includes initialisation, preparation, confirmation, validation, final persistence/export. Whole-process CPU additionally includes the fixed internal warmup; process maxRSS covers the entire worker.
- Cache I/O counters describe payload bytes read/written, not filesystem allocation or every metadata syscall. Reopened mode includes first-session I/O through cacheTotalIo.
- GC and subsystem wall metrics can overlap. Endpoint heap/external/ArrayBuffer samples are not instantaneous peaks; only process maxRSS is an OS high-water mark.
- A live progress snapshot is INCOMPLETE. Copied successful workers do not certify unexecuted repetitions, missing controls or the rest of that matrix.

The machine-readable JSON includes full distributions, paired CPU/latency/RSS contrasts, preparation and fingerprint cost, hits/misses, I/O, GC, heap and retained-cache measurements. Raw evidence and failed/incomplete attempts remain preserved.
