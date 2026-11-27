export interface OfdDocumentMeta {
  docId: string;
  title: string;
  author: string;
  creationDate: string;
}

export interface OfdTextObject {
  id: string;
  x: number;
  y: number;
  size: number;
  font?: string;
  color?: string;
  text: string;
}

export interface OfdPage {
  pageId: number;
  widthMm: number;
  heightMm: number;
  textObjects: OfdTextObject[];
}

export interface OfdPackageManifest {
  files: Record<string, string>;
  pageCount: number;
}

export class WriterOfdPackageEngine {
  public static buildOfdXml(meta: OfdDocumentMeta): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<ofd:OFD xmlns:ofd="http://www.ofdspec.org/2016" Version="1.0" DocType="OFD">
  <ofd:DocBody>
    <ofd:DocInfo>
      <ofd:DocID>${meta.docId}</ofd:DocID>
      <ofd:Title>${meta.title}</ofd:Title>
      <ofd:Author>${meta.author}</ofd:Author>
      <ofd:CreationDate>${meta.creationDate}</ofd:CreationDate>
    </ofd:DocInfo>
    <ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot>
  </ofd:DocBody>
</ofd:OFD>`;
  }

  public static buildDocumentXml(pages: OfdPage[]): string {
    const pagesXml = pages
      .map(
        (p) =>
          `    <ofd:Page ID="${p.pageId}" BaseLoc="Pages/Page_${p.pageId}/Content.xml"/>`
      )
      .join("\n");

    return `<?xml version="1.0" encoding="UTF-8"?>
<ofd:Document xmlns:ofd="http://www.ofdspec.org/2016">
  <ofd:CommonData>
    <ofd:MaxUnitID>${pages.length * 100}</ofd:MaxUnitID>
    <ofd:PageArea>
      <ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox>
      <ofd:ApplicationBox>0 0 210 297</ofd:ApplicationBox>
    </ofd:PageArea>
  </ofd:CommonData>
  <ofd:Pages>
${pagesXml}
  </ofd:Pages>
</ofd:Document>`;
  }

  public static buildPageContentXml(page: OfdPage): string {
    const textBlocks = page.textObjects
      .map((t) => {
        const fontStr = t.font ? ` Font="${t.font}"` : "";
        const colorStr = t.color ? ` FillColor="${t.color}"` : "";
        return `      <ofd:TextObject ID="${t.id}" Boundary="${t.x} ${t.y} 100 ${t.size}" Size="${t.size}"${fontStr}${colorStr}>
        <ofd:TextCode X="${t.x}" Y="${t.y}">${t.text}</ofd:TextCode>
      </ofd:TextObject>`;
      })
      .join("\n");

    return `<?xml version="1.0" encoding="UTF-8"?>
<ofd:Page xmlns:ofd="http://www.ofdspec.org/2016">
  <ofd:Area>
    <ofd:PhysicalBox>0 0 ${page.widthMm} ${page.heightMm}</ofd:PhysicalBox>
  </ofd:Area>
  <ofd:Content>
    <ofd:Layer Type="Body">
${textBlocks}
    </ofd:Layer>
  </ofd:Content>
</ofd:Page>`;
  }

  public static generateOfdPackage(
    meta: OfdDocumentMeta,
    pages: OfdPage[]
  ): OfdPackageManifest {
    const files: Record<string, string> = {};

    files["OFD.xml"] = this.buildOfdXml(meta);
    files["Doc_0/Document.xml"] = this.buildDocumentXml(pages);

    for (const page of pages) {
      files[`Doc_0/Pages/Page_${page.pageId}/Content.xml`] =
        this.buildPageContentXml(page);
    }

    return {
      files,
      pageCount: pages.length
    };
  }
}
