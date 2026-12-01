# Printers

Photobox sends the photos directly via IPP to the printer. No driver, no CUPS and no USB cable are needed. It was built for the **Canon SELPHY CP1500** and also works with other printers that are on the network, support AirPrint or IPP and accept JPEG.


![Printers page in the admin area with ink and paper counters](images/admin-printers.png)

## Setting up a SELPHY via Wi-Fi

1. Connect the SELPHY to the Wi-Fi and give it a fixed IP address in the router.
2. Enter the address in the admin area under "Printers", or set it with `PHOTOBOX_PRINTER_URI`, for example `ipp://192.168.1.50:631/ipp/print`.
3. Tap "Test print".

Avoid USB via Gutenprint for the CP1500; it often hangs after the first print.

What Photobox does:

- Every photo is prepared as 1872 × 1248 pixels (postcard 100 × 148 mm at 300 dpi), with party name and date.
- The printer state is queried via IPP every 10 seconds. Out of paper, ink empty, paper jam and wrong paper or ink appear in the admin area, at the box and on the guest phone. The job waits until the problem is fixed.
- The printer reports no fill level, so Photobox counts every print: 108 per set and 54 per ink cassette (set RP-108). With 10 prints left, the admin area warns. Reset the counter under "Printers" after changing. The capacities are set per printer.

## Several printers

Up to 8 printers can be added under "Printers", for example an inkjet such as the Epson ET-2720 for testing. Photobox checks when adding that the printer answers and accepts JPEG.

- Each printer has its own address, paper size, scaling and counter.
- Exactly one is the photo box printer. Switch with "Use as photo box printer", but not while printing.
- Paper size "Automatic" uses what the printer reports as loaded. Otherwise the 100 × 148 mm postcard for a SELPHY and 10 × 15 cm photo paper (4 × 6 inch, 101.6 × 152.4 mm) for other printers. If the printer offers neither, its default applies. When the printer is active, the admin area lists all sizes it reports.
- The photo has an aspect ratio of 3:2 and does not fit A4 borderless. "Fit the whole photo" leaves a border, "Fill the sheet" crops. Not every printer honors this.
- For inkjets, leave the counters at 0; then nothing is counted and nothing is warned.
- `PHOTOBOX_PRINTER_URI` adds a printer with this address at start. It only becomes active while no printer is chosen in the admin area.

Simulate printers without hardware:

```
node backend/src/tools/fake-printer.js 8631          # SELPHY
node backend/src/tools/fake-printer.js 8632 epson    # inkjet with A4 and 10 x 15
curl "http://127.0.0.1:8631/error?text=OUT%20OF%20PAPER"   # simulate a fault, without text = ready again
```

## Encrypted connection (ipps)

Some printers, for example the Epson ET-2720, answer unencrypted IPP with "HTTP 426 Upgrade Required". Photobox then switches to `ipps://` by itself, that is TLS on the same port 631. You can also enter the address as `ipps://192.168.1.60` right away.

Printers ship with a self-signed certificate that cannot be verified through a certificate authority. Photobox therefore remembers its SHA-256 fingerprint at the first contact and afterwards accepts exactly this certificate. If the printer later shows a different one, nothing is sent and the admin area reports it. After resetting the printer, use "Accept new certificate" on the printer card. The SELPHY stays on unencrypted IPP.

## Printing survives restarts

Every copy of a print job is stored separately in the database (table `print_copies`). If the container restarts in the middle of printing, Photobox continues where it was: finished copies are not repeated, missing ones are printed. Every submission to the printer carries its own name. If it is unclear after a crash whether the printer received a submission, Photobox asks the printer via IPP for this name and only prints again if the printer does not know it. If the printer is unreachable at that moment, the job waits. Printers that keep no job list get an unclear submission again; in the worst case one copy comes out twice, but none is missing.

## CUPS (without a container)

Only if the printer cannot be reached over the network, there is the way via CUPS: set `"printMode": "cups"` in `config.json` (or `PHOTOBOX_PRINT_MODE=cups`). Then the admin area also offers a search for USB printers and the CUPS queues. The CP1500 needs Gutenprint 5.3.5 or newer for this. `deploy/install-pi.sh` installs CUPS and Gutenprint.
