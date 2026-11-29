<div align="center">

# Web Office

**Modern, Offline-First, Full-Stack Collaborative Open-Source Browser Office Suite**

Word Processor · Spreadsheets · Presentations · PDF Raster Rendering & Annotations · Team Collaboration Space

<p>
  <a href="./README.md">简体中文</a> | <strong>English</strong> •
  <a href="https://annisun2016.github.io/web-office/">Live Demo</a>
</p>

<p>
  <a href="https://github.com/Annisun2016/web-office/actions/workflows/ci.yml"><img src="https://github.com/Annisun2016/web-office/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://annisun2016.github.io/web-office/"><img src="https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0EA5E9?style=flat-square&logo=githubpages&logoColor=white" alt="Live Demo" /></a>
  <img src="https://img.shields.io/badge/TypeScript-5.6%20Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Vite-5.4-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite" />
  <img src="https://img.shields.io/badge/Go-Backend%20Collab-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Go" />
  <img src="https://img.shields.io/badge/Vitest-265%20Suites%20%7C%201405%20Passed-16A34A?style=flat-square&logo=vitest&logoColor=white" alt="Tests" />
  <img src="https://img.shields.io/badge/PDF.js-Raster%20Engine-DC2626?style=flat-square" alt="PDF.js" />
  <img src="https://img.shields.io/badge/i18n-简体中文%20%7C%20English-F59E0B?style=flat-square" alt="i18n" />
  <img src="https://img.shields.io/badge/Docker-Ready-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-7C3AED?style=flat-square" alt="License" /></a>
</p>

<p>
  <a href="#highlights">Highlights</a> •
  <a href="#four-core-applications">Applications</a> •
  <a href="#collaboration-space">Collaboration</a> •
  <a href="#format-compatibility">Formats</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#quick-start">Quick Start</a> •
  <a href="#quality--testing">Testing</a> •
  <a href="#license">License</a>
</p>

</div>

---

## Highlights

| Feature | Description |
| :--- | :--- |
| **All-in-One Office Suite** | Native browser **Writer**, **Spreadsheets (ET)**, **Presentations (WPP)**, and **PDF Reader & Annotator** with multi-tab parallel editing. |
| **Custom CJK Typography Engine** | Built-in twips-based pagination kernel (`TypoLib`) supporting Kinsoku line breaking, punctuation compression, CJK/Latin spacing, vertical layout, multi-column, footnotes, and formal document grids. |
| **High-Fidelity Bi-Directional Codecs** | Full read/write support for `.docx`, `.xlsx`, `.pptx`, `.pdf`, plus legacy `.doc`, `.xls`, and `.ppt`, including OOXML charts, tracked formatting revisions, animations, dynamic arrays, and native PDF outlines/annotations. |
| **Offline-First + Real-Time Collab** | Local IndexedDB persistence with incremental Diff/Patch undo stacks, paired with an optional Go backend offering WebSocket + CRDT convergence, OpLog replay, and granular role permissions. |

---

## Four Core Applications

### 1. Word Processor (Writer & TypoLib)
- **WYSIWYG Physical Pagination**: Character-level layout built on `Normal.dotm` margins and document grids, supporting Print, Web, Outline, Reading, Eye-Care Green, and Dark themes.
- **Advanced Layout & Tables**: CJK Kinsoku, widow/orphan control, text wrapping, cross-page table row splitting with repeating headers and seam borders, merged/split cells, and recursive table formulas (`SUM`, `PRODUCT`, `AVERAGE`, `MAX`, `MIN`, `COUNT`, `ABS`, `ROUND`, `INT`).
- **Review & Long Documents**: Character (`<w:rPrChange>`) and paragraph (`<w:pPrChange>`) format revision tracking, insert/delete redlining, comments, cross-page TOC with heading numbering, footnotes/endnotes, `<m:oMath>` equations, SmartArt, and wildcard/format find-and-replace.

### 2. Spreadsheets (ET)
- **Calculation Engine**: AST formula evaluator with 450+ built-in functions, dynamic array spill (`#SPILL!`), `LET` / `LAMBDA`, Gauss-Seidel iterative calculation, volatile `F9` recalculation, and cross-sheet reference rewriting.
- **High-Productivity Grid**: 10,000-row dynamic grid capacity, freeze panes, `Shift+Click` and `Ctrl/Cmd+Click` non-contiguous multi-selection with Name Box batch operations, 3-key custom sorting (including single-row merged cells), conditional formatting priorities (`stopIfTrue`), data validation, and Pivot Tables.
- **Printing & Interop**: Print areas, repeating header rows, multi-page print preview, `.xlsx` (including `xl/metadata.xml` for dynamic arrays), and legacy `.xls` (BIFF8 multi-sheet, UTF-16LE sheet names, merged ranges, column widths, and `CONTINUE` SST records).

### 3. Presentations (WPP)
- **Slide Master & Canvas**: Slide master view with style inheritance, 16:9 ↔ 4:3 proportional reflow, 8-handle inverse-transform resizing, grouped object scaling & center rotation, marquee multi-select, smart snapping guides, gridlines, and layer format painter (`Ctrl/Cmd+Shift+C/V`).
- **Transitions & Delivery**: Fade, push, wipe, split, zoom, cube, and `Morph` transitions; click/with/after multi-step animations; fullscreen slideshow, Presenter View (timer, speaker notes, next-slide miniature preview), laser pointer, ink highlighter, and rehearse timings.
- **Structured Slide Management**: Thumbnail miniature previews, collapsible slide sections with counts and inline rename, multi-series column & line charts, and bi-directional `.pptx` theme/placeholder/timing support.

### 4. PDF Reader, Raster Renderer & Annotator
- **Dual-Engine Rendering**: Integrates `pdfjs-dist` with an isolated Web Worker bundle for pixel-accurate rasterization of embedded fonts, CMYK colors, vectors, and scans, with automatic fallback to a custom Canvas 2D vector renderer.
- **Native Annotations & Outlines**: Highlight, underline, strikethrough, sticky notes, free text, stamps, handwritten signatures, and ink paths with ISO 32000 `/Annots` and `/Outlines` bi-directional read/write.
- **PDF Toolbox**: AcroForm `/Rect`-positioned form filling, full-text search highlighting, `Ctrl/Cmd+G` page jump, single/two-page view, encrypted PDF unlocking, split/merge/rotate/watermark, offline OCR, and one-click conversion to Writer/ET/WPP.

---

## Collaboration Space

Built-in full-stack collaboration workspace (`src/docspace/` + `server/`):

- **Real-Time Sync & Offline Resilience**: WebSocket transport + LWW cell CRDT convergence and remote cursor presence; Go backend persists `collab_ops_log` with authoritative CRDT timestamps and site metadata for disconnect replay.
- **Rooms & Granular Permissions**: Personal drive, collaboration rooms, form collection, Virtual Data Rooms (VDR), and public share links with role gates (**Full Edit / Review Only / Comment Only / Form Fill / Custom Filter / Read-Only**), dynamic watermarks, and download/print guards.
- **Versioning & Safety**: Snapshot history preview/rollback, concurrent save conflict guard, and atomic IndexedDB multi-window write protection.

---

## Format Compatibility

| Format | Import | Online Edit | Export | Fidelity Highlights |
| :--- | :---: | :---: | :---: | :--- |
| **`.docx`** | ✅ | ✅ | ✅ | Styles, pagination, tables, formulas, DrawingML charts, headers/footers, format revisions |
| **`.xlsx`** | ✅ | ✅ | ✅ | Multi-sheet, formulas, styles, merges, conditional formatting, validation, pivot tables, `metadata.xml` |
| **`.pptx`** | ✅ | ✅ | ✅ | Multi-layout master placeholders, theme colors, grouped shapes, notes, `<p:timing>`, `Morph` |
| **`.pdf`** | ✅ | ✅ | ✅ | PDF.js raster rendering, native `/Outlines` & `/Annots` read/write, incremental save, AcroForm |
| **`.doc` / `.xls` / `.ppt`** | ✅ | ✅ | ✅ | OLE2/CFBF compound documents, BIFF8 multi-sheet & long SST, embedded images, `SlideListWithText` |

---

## Architecture

```mermaid
flowchart TB
    subgraph Client["Browser Engine (TypeScript Strict + Vite)"]
        Shell["Multi-Tab Shell & Bilingual Ribbon / Command Palette"]
        Writer["Writer & TypoLib\nPhysical Pagination Kernel"]
        ET["ET Spreadsheet Engine\nAST Formulas + Pivot Tables"]
        WPP["WPP Presentation Engine\nMasters / Layers / Slideshow"]
        PDF["PDF Engine\nPDF.js Raster + Native Object Graph"]
        Codec["Document Codecs\nDOCX / XLSX / PPTX / PDF / OLE2"]
        Persist["Incremental Diff/Patch Undo & IndexedDB Sync"]
        CRDT["Client CRDT Convergence & Presence Tracker"]
    end

    subgraph Server["Go Collaboration Backend (server/)"]
        API["HTTP REST API\nVFS / Rooms / Permissions / Versions"]
        Hub["WebSocket CollabHub\nCRDT Metadata Injection & OpLog Replay"]
        DB["PostgreSQL / Local Storage\nfiles / versions / collab_ops_log"]
    end

    Shell --> Writer & ET & WPP & PDF
    Writer & ET & WPP & PDF --> Codec
    Shell --> Persist
    Shell <--> CRDT
    CRDT <--> Hub
    Shell <--> API
    API & Hub --> DB
```

---

## Quick Start

### Prerequisites
- **Node.js**: `22.x` recommended (`>= 18.20`)
- **Go** *(optional, for collaboration backend)*: `1.22+`
- **Docker** *(optional, for containerized deployment)*

### 1. Frontend-Only Mode (Offline Office)

```bash
npm install
npm run dev
# Open http://localhost:8080/
```

### 2. Full-Stack Collaboration Mode (Frontend + Go Backend)

```bash
# Starts frontend (8080) and Go DocSpace backend (8090)
npm run start:all
```

### 3. Production Build & Docker

```bash
npm run build
npm run preview

# Docker Compose (port 8080)
docker compose up --build

# Full stack with PostgreSQL persistence
docker compose -f docker-compose.postgres.yml up --build
```

---

## Quality & Testing

Strict static AST quality gates are enforced across the repository (max 40 effective lines per function, zero `any`, zero empty `catch`):

```bash
npm run typecheck                 # TypeScript strict typecheck
npm test                          # All 265 Vitest suites (1,405 tests + AST gates)
npx playwright test               # Playwright end-to-end browser regression tests
cd server && go test -race ./...  # Go backend unit, race, and integration tests
```

---

## Contributing

Issues and Pull Requests are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md) before submitting changes.

---

## License

Released under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)**:

- **Allowed**: Free personal and enterprise use, study, modification, and self-hosting.
- **Required**: If you modify this software and offer it as a network service (e.g., Web / SaaS), you must disclose the complete source code of your modifications under AGPL-3.0 and preserve copyright notices.
- **Commercial License**: For proprietary integration or commercial redistribution without AGPL obligations, please contact the author for a commercial license.
