# Open China Files

Opens Chinese OFD files (GB/T 33190-2016), turns batches of them into PDF, converts CNKI papers (CAJ, KDH, NH) to PDF, and turns WPS spreadsheets (ET) into XLSX or CSV, all in the browser. Files are never uploaded.

Site: https://gityuantao.github.io/open-china-files/

## Develop

```bash
npm install
npm run dev
npm run build
npm test            # end-to-end checks on dist/, needs Playwright's chromium headless shell
```

- `npm run sample` rebuilds the fictional sample files.
- `scripts/build-font.sh` rebuilds the two Noto Serif subsets (SIL OFL 1.1).
- Third-party licenses are written to `public/licenses.txt` on every build.

OFD parsing and PDF output come from [ofd2pdf-ts](https://github.com/ZiGmaX809/ofd2pdf-ts) (Apache-2.0), with small build-time changes listed in `vite.config.ts`. CAJ conversion comes from [caj2pdf-rust](https://github.com/rwv/caj2pdf-rust) (MIT); its optional CNKI font pack is not used or distributed here, see `vite.config.ts`. ET files are read with [SheetJS Community Edition](https://docs.sheetjs.com/) (Apache-2.0), installed from cdn.sheetjs.com because the npm copy is out of date.
