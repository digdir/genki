"""Two synthetic .docx files with features the public ones lack or have little of: tracked insertions and
deletions, comments, real footnotes and endnotes, a caption under a picture and a table, header/footer, numbered
headings (Heading 1-3 with numbering), a custom heading style that only has outlineLvl, and fake headings
(bold paragraphs with no style). Stdlib only. Usage: python3 -I make_synthetic.py OUTDIR"""
import sys, zipfile, base64, os
W='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')
def p(text, style=None, extra=''):
    s=f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ''
    return '<w:p>'+s+f'<w:r><w:t xml:space="preserve">{text}</w:t></w:r>{extra}</w:p>'
def bold(text): return f'<w:p><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>{text}</w:t></w:r></w:p>'
fn=lambda i:f'<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="{i}"/></w:r>'
en=lambda i:f'<w:r><w:rPr><w:rStyle w:val="EndnoteReference"/></w:rPr><w:endnoteReference w:id="{i}"/></w:r>'
SPAN='<w:gridSpan w:val="2"/>'
def table(rows):
    out='<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>'+'<w:gridCol w:w="3000"/>'*max(len(r) for r in rows)+'</w:tblGrid>'
    for r in rows:
        out+='<w:tr>'+''.join(f'<w:tc><w:tcPr>{SPAN if c.startswith("SPAN:") else ""}</w:tcPr>{p(c.replace("SPAN:",""))}</w:tc>' for c in r)+'</w:tr>'
    return out+'</w:tbl>'
IMG='<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Bilde 1" descr="Alternativ tekst for figuren"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="x.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
num=lambda lvl:f'<w:numPr><w:ilvl w:val="{lvl}"/><w:numId w:val="1"/></w:numPr>'
def hnum(text,lvl): return f'<w:p><w:pPr><w:pStyle w:val="Heading{lvl+1}"/>{num(lvl)}</w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>'
def li(text,lvl=0): return f'<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="{lvl}"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>'
STYLES=f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles {W}>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
<w:style w:type="paragraph" w:customStyle="1" w:styleId="Kapitteloverskrift"><w:name w:val="Kapitteloverskrift"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:customStyle="1" w:styleId="Underpunkt"><w:name w:val="Underpunkt"/><w:basedOn w:val="Heading2"/></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/></w:style>
<w:style w:type="paragraph" w:styleId="EndnoteText"><w:name w:val="endnote text"/></w:style>
<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="EndnoteReference"><w:name w:val="endnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style></w:styles>'''
NUMBERING=f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering {W}>
<w:abstractNum w:abstractNumId="0">{''.join(f'<w:lvl w:ilvl="{i}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="{".".join("%"+str(k+1) for k in range(i+1))}"/></w:lvl>' for i in range(3))}</w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>'''
def notes(kind, items):
    sep=f'<w:{kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:{kind}><w:{kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:{kind}>'
    body=''.join(f'<w:{kind} w:id="{i}"><w:p><w:pPr><w:pStyle w:val="{"FootnoteText" if kind=="footnote" else "EndnoteText"}"/></w:pPr><w:r><w:t xml:space="preserve">{t}</w:t></w:r></w:p></w:{kind}>' for i,t in items)
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:{kind}s {W}>{sep}{body}</w:{kind}s>'
def hf(tag,text): return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:{tag} {W}>{p(text)}</w:{tag}>'
def build(path, body, comments=None):
    rels=('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      '<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      '<Relationship Id="rIdN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
      '<Relationship Id="rIdF" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>'
      '<Relationship Id="rIdE" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/>'
      '<Relationship Id="rIdH" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
      '<Relationship Id="rIdFt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
      '<Relationship Id="rIdC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
      '<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>')
    ct=('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
      '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>'
      '<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>'
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
      '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>')
    sect='<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/><w:footerReference w:type="default" r:id="rIdFt"/></w:sectPr>'
    with zipfile.ZipFile(path,'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml',ct)
        z.writestr('_rels/.rels','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr('word/_rels/document.xml.rels',rels)
        z.writestr('word/document.xml',f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W}><w:body>{body}{sect}</w:body></w:document>')
        z.writestr('word/styles.xml',STYLES); z.writestr('word/numbering.xml',NUMBERING)
        z.writestr('word/footnotes.xml',notes('footnote',[(1,'Fotnotetekst om lovgrunnlaget.'),(2,'Andre fotnote med kilde.')]))
        z.writestr('word/endnotes.xml',notes('endnote',[(1,'Sluttnote med utfyllende merknad.')]))
        z.writestr('word/header1.xml',hf('hdr','Topptekst Direktoratet saksnummer'))
        z.writestr('word/footer1.xml',hf('ftr','Bunntekst side og dato'))
        z.writestr('word/comments.xml',f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments {W}>'+''.join(f'<w:comment w:id="{i}" w:author="X"><w:p><w:r><w:t>{t}</w:t></w:r></w:p></w:comment>' for i,t in (comments or [])) + '</w:comments>')
        z.writestr('word/media/image1.png',PNG)
out=sys.argv[1]
b1=(p('Rapport om tilskuddsordningen','Title')+hnum('Innledning',0)+p('Dette kapitlet beskriver bakgrunnen for ordningen.',None,fn(1))
 +hnum('Bakgrunn',1)+p('Ordningen ble etablert for å styrke samarbeidet mellom kommunene.')
 +hnum('Formål og avgrensning',2)+p('Formålet er bedre tjenester for innbyggerne.',None,en(1))
 +li('Første punkt i listen')+li('Andre punkt i listen')+li('Underpunkt a',1)+li('Underpunkt b',1)
 +hnum('Tall og resultater',0)+p('Tabell 1 viser tildelingene per år.')+p('Tabell 1 Tildelinger per år','Caption')
 +table([['År','Søknader','Tildelt'],['2024','120','45'],['2025','140','52'],['SPAN:Sum','262']])
 +IMG+p('Figur 1 Utvikling i antall søknader','Caption')
 +hnum('Vurdering',0)+p('Departementet vurderer at ordningen virker etter hensikten.',None,fn(2)))
build(os.path.join(out,'s01.docx'),b1)
ins=lambda t:f'<w:ins w:id="90" w:author="X" w:date="2026-01-01T00:00:00Z"><w:r><w:t xml:space="preserve">{t}</w:t></w:r></w:ins>'
dele=lambda t:f'<w:del w:id="91" w:author="X" w:date="2026-01-01T00:00:00Z"><w:r><w:delText xml:space="preserve">{t}</w:delText></w:r></w:del>'
cm=lambda:'<w:commentRangeStart w:id="0"/><w:r><w:t xml:space="preserve">kommentert tekst </w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>'
b2=(p('Høringsnotat om endringer i forskriften','Title')
 +p('Kapittel 1 Bakgrunn','Kapitteloverskrift')+p('Forslaget ',None,ins('innfører nye regler ')+dele('opphever gamle regler ')+'<w:r><w:t>for saksbehandlingen.</w:t></w:r>')
 +p('Punkt 1.1 Gjeldende rett','Underpunkt')+p('Etter gjeldende rett skal ',None,cm()+'<w:r><w:t>søknaden behandles innen tre uker.</w:t></w:r>')
 +bold('Departementets forslag')+p('Departementet foreslår at fristen utvides til seks uker.',None,fn(1))
 +bold('Økonomiske konsekvenser')+p('Forslaget har ingen vesentlige økonomiske konsekvenser.',None,en(1))
 +table([['Paragraf','Gjeldende','Forslag'],['§ 3','tre uker','seks uker']]))
build(os.path.join(out,'s02.docx'),b2,[(0,'Kommentar fra saksbehandler om fristen')])
