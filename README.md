# Open China Files

Opens Chinese OFD files (GB/T 33190-2016) in the browser and saves them as PDF. Files are never uploaded.

Site: https://gityuantao.github.io/open-china-files/

## Develop

```bash
npm install
npm run dev
npm run build
npm test            # end-to-end checks on dist/, needs Playwright's chromium headless shell
```

- `npm run sample` rebuilds the fictional sample file.
- `scripts/build-font.sh` rebuilds the Noto Serif subset (SIL OFL 1.1).
- Third-party licenses are written to `public/licenses.txt` on every build.

OFD parsing and PDF output come from [ofd2pdf-ts](https://github.com/ZiGmaX809/ofd2pdf-ts) (Apache-2.0).
