# CrispScan Studio

A document scanning and OCR workspace that runs in the browser. Import or capture a page, crop it to four corners, straighten the perspective, enhance it, read the text, then export a PDF or JPEG.

Pages, original images, filtered results, and OCR text stay in **IndexedDB** on the device. The project is a static site: no Node, build step, database, or PHP.

## Screenshots

The library lists folders and documents. Sample pages are drawn on first launch.

![Library with three sample documents](docs/library.png)

Open a document to reorder pages, add scans, extract a selection, export, or print.

![Document workspace for a single receipt](docs/document.png)

## Requirements

- A current desktop or mobile browser (Chrome, Edge, Firefox, or Safari)
- Open the app over `http://` or `https://`. Do not open the HTML file with `file://`; ES modules and the camera will not work
- The camera is available only on `https://` or on local `localhost`
- First launch and OCR need access to a CDN so the UI libraries and language data can load

## Run with XAMPP

1. Copy this folder into the Apache document root and name it `crispscan`. On Windows that is often `C:\xampp\htdocs\crispscan`.
2. Start Apache from the XAMPP control panel.
3. Open [http://localhost/crispscan/](http://localhost/crispscan/).

## Deploy on cPanel

1. In cPanel, open **File Manager** and go to `public_html`.
2. Create a folder named `crispscan` and open it.
3. Upload the files from this repository (`index.html`, `.htaccess`, `assets`, `docs`, `README.md`, and `LICENSE`). Do not wrap them in another project folder.
4. `index.html` must sit at `public_html/crispscan/index.html`. Do not leave an extra nested folder with the same name.
5. Show hidden files and confirm `.htaccess` was uploaded. It serves `.js` as `application/javascript`. Without that, module scripts fail on some hosts.
6. Issue a certificate under **SSL/TLS Status** (or AutoSSL).
7. Open `https://your-domain/crispscan/`.

To serve the app at the domain root, put the files directly in `public_html` and open `https://your-domain/`.

Each visitor’s documents stay in that visitor’s browser. Nothing is written to the host disk. Bootstrap, PDF.js, jsPDF, JSZip, and Tesseract.js are loaded by the browser from a CDN.

## First launch

If the local database is empty, the app draws three sample documents on a canvas: an English invoice, a Chinese memo, and a café receipt. Deleting every document later does not create them again.

## Features

- **Capture:** camera (resolution, front/rear, torch when the device supports it, shutter flash); drag-and-drop or file picker for JPG, PNG, and WEBP; multi-page PDFs rendered page by page with PDF.js.
- **Crop:** four draggable corners, a 2.5× loupe while dragging, a Sobel edge suggestion, reset corners, and rotate 90° left or right.
- **Straighten:** a homography that maps the quadrilateral onto a rectangular page.
- **Filters:** Original, Photo, Document, Clear, Color, and B&W, with an intensity slider. Clear whitens a gray paper background and keeps dark ink.
- **OCR:** Tesseract.js with English, Simplified Chinese, Spanish, and other languages. The text can be edited, copied, and saved back onto the page.
- **Export:** multi-page PDF (A4, Letter, fit to image, orientation, compression); a single JPEG or a ZIP of several JPEGs at 10%–100% quality; the system share sheet, with a download fallback; a print stylesheet.
- **Library:** create, rename, and delete folders (Root cannot be deleted; its documents move back to Root); search by title or OCR text; reorder, append, extract, and merge pages; re-crop from the original image.
- **Backup:** one ZIP of the whole workspace, restored with merge or overwrite.

## Layout

| Path | Role |
| --- | --- |
| `index.html` | Page shell and CDN imports |
| `.htaccess` | Default document and JavaScript MIME type for cPanel / Apache |
| `assets/css/styles.css` | Interface, loupe, dark mode, and print rules |
| `assets/js/db.js` | IndexedDB and sample documents |
| `assets/js/cropper.js` | Corners, loupe, and perspective warp |
| `assets/js/filters.js` | Pixel filters |
| `assets/js/ocr.js` | Tesseract wrapper |
| `assets/js/exporter.js` | PDF, JPEG, share, and print |
| `assets/js/pages.js` | Document and page operations |
| `assets/js/backup.js` | ZIP backup and restore |
| `assets/js/app.js` | UI controller |
| `docs/` | Screenshots used in this README |
| `LICENSE` | MIT License |

## Backup archive

The ZIP contains:

- `manifest.json` — app name, version, and export time
- `folders.json`, `documents.json`, and `pages.json`
- `images/<pageId>/raw.jpg`, `cropped.jpg`, and `processed.jpg`

Restore with **Merge** (new ids are added to the current workspace) or **Overwrite** (the current workspace is replaced).

## Data in the browser

The database name is `CrispScanStudio`. Clearing site data for this origin deletes every document. Download a backup ZIP before switching computers or browsers. The theme preference is stored in `localStorage` under `crispscan-theme`. Images are not stored in `localStorage`.

## License

This project is released under the [MIT License](LICENSE). You may use, modify, and redistribute it if the copyright notice and license text stay with the copy.

Bootstrap, Font Awesome, PDF.js, jsPDF, JSZip, and Tesseract.js keep their own upstream licenses. Those libraries are loaded from a CDN and are not vendored in this repository.
