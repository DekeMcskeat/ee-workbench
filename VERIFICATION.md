# NEC table checks

All tables were compared with the 2026 NEC on December 28 and 29, 2026. The comparison was done by AI from images of the pages. Have a qualified person check the values before you rely on them.

## Results

| Table | Result |
|---|---|
| 310.16, wire ampacity | Matches |
| 310.15(B)(1)(1), ambient temperature | Matches |
| 310.15(C)(1), more than three conductors | Matches |
| 240.4(D), small conductors | Matches |
| 240.6(A), breaker sizes | Added 10 A |
| 250.122, ground wire | Fixed aluminum at 5000 and 6000 A: 1250 kcmil, was 1200 |
| 430.250, three-phase motors | Added 125, 150 and 200 HP at 200, 208 and 230 V |
| 430.7(B), motor code letters | Matches |
| 120.42(A), office and warehouse lighting | Values match. Fixed the note about continuous load |
| 120.45, lighting demand | Added, warehouses only |
| 120.47, receptacle demand | Added |
| 120.56, kitchen equipment demand | Added |
| Chapter 9 Table 1, conduit fill | Matches |
| Chapter 9 Table 4, EMT | Matches |
| Chapter 9 Table 5, THHN | Matches |
| Chapter 9 Table 8, temperature adjustment | Fixed aluminum: 0.00330, was 0.00403 |
| Chapter 9 Table 9, resistance and reactance | Matches. Added aluminum conduit |

## Rules to know about

- **Lighting:** the 2026 values don't include the extra 25% for continuous load. Add it when you size wire and breakers.
- **Office receptacles:** the load is at least 1 VA per square foot, even after demand factors (120.14(J), 120.43). The app only knows the floor area if you fill in a panel's Load tab.
- **Demand factors:** worked out on each feeder's total, then applied evenly to each phase. For kitchen equipment, each phase also carries at least its two largest units. The NEC sets that minimum for the whole feeder; the app is stricter.
- **Annex D:** examples D3 and D3(a) are in the tests, and the app gets the same feeder amps.
- **10 A breakers:** the app picks 15 A or larger because 10 A circuits can't feed receptacles (210.18, 210.23(A)).
- **Large wire:** Chapter 9 Table 9 skips 700, 800 and 900 kcmil and stops at 1000. The app can't work out voltage drop for sizes that aren't in it.

Some sections moved in 2026. Article 220 is now 120, 215.2 is now 215.4, and 450.3(B) is now 450.5(B).

## Fault current

The app uses the [Eaton/Bussmann point-to-point method](https://www.eaton.com/content/dam/eaton/products/electrical-circuit-protection/fuses/solution-center/bus-ele-tech-lib-short-circuit-current-calculations.pdf):

    f = (1.732 x L x I) / (C x n x E)
    M = 1 / (1 + f)

L is the length in feet, I is the upstream fault current, C is the wire constant, n is the number of parallel sets, and E is the line-to-line voltage.

Version 0.3.1 left out the voltage, so its answers were far too low. For 20 kA, 100 ft, C = 20,000 and 480 V it gave about 115 A. The right answer is about 14,700 A. Redo any check made with that version. Two of Eaton's own examples are now in the tests.
