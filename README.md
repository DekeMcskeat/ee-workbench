# EE Workbench

Electrical calculations for building power systems, based on the 2026 NEC. It runs in your browser, and projects are saved there. There is no account or server.

![One-line view with a feeder selected](docs/one-line.jpg)

## What it does

- **One-line:** build a system from the utility down to the loads. Feeders pick up their load, voltage and fault current from the system, and you can type over any of them. NEC demand factors for receptacles, warehouse lighting and commercial kitchen equipment are included.
- **Calculators:** voltage drop, conduit fill, conductor sizing, load, transformer, power factor and motor starting.
- **Field:** record measurements and compare them with the design.
- **Schedule:** list everything in a project.

You can open any result to see each step and the NEC section behind it. One-line results and schedules export to PDF. Panels and schedules also export to CSV.

## Run it

You need [Node.js](https://nodejs.org) 22.12 or newer.

```bash
npm install
npm run ui
```

Then open the address it prints.

| Command | What it does |
|---|---|
| `npm test` | Checks types and runs the tests |
| `npm run ui:build` | Builds the site into `ui-dist` |

## Before you rely on it

This is a design aid. Have a licensed engineer review the results, and check them against the code your area has adopted.

- If a value isn't in the app, you get an error instead of a guess.
- Projects are saved in one browser only. Use **Projects** to download a backup.
- Version 0.3.1 reported fault current far too low. Redo any fault-current or interrupting-rating check made with it.

Not included yet:

- Lighting loads other than offices and warehouses
- Single-phase and synchronous motors
- Conduit fill for anything but EMT
- Demand factors for homes, hotels, motors and welders
- C values for fault current, which you enter from a Bussmann or similar table

[VERIFICATION.md](VERIFICATION.md) lists which NEC tables were checked and what changed.

## Code layout

- `src/core/calc`: the calculations
- `src/core/tables`: NEC table values
- `src/core/report`: PDF and CSV exports
- `src/core/persistence`: saved projects and backups
- `src/tests`: tests, with expected answers worked out by hand
- `ui/src`: the website
