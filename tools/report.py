"""Build the standalone Polish report from measured QA data and decoded test frames."""
import argparse
import base64
import collections
import csv
import json
import re
import subprocess
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
DOC=ROOT/'docs'
BUILD=ROOT/'build'
NAMES="""Odtwarzanie bez przeglądarki
Przygotowanie HTML bez Node
Kompilacja i weryfikacja Rattle
Modele formalne AnTT
Pula pamięci powierzchni
Zmienne, metadane i czas klipów
Rejestr kompozycji, foldery i schematy
Szablony JSX i TSX do HTML
Tailwind CSS
GSAP i sterowanie klatką
Oczekiwanie na zasoby i anulowanie
Walidacja i naprawa Scene IR
Import RSCENE z dźwiękiem
Eksport RSCENE i edytowalne warstwy
Izolacja projektu
DOM i selektory CSS
Transformacje afiniczne 16.16
Sprężyny, krzywe i interpolacja
Powtarzalne liczby losowe i szum 2D–4D
Interpolacja kolorów
Krzywe SVG, morfing i kształty
Fonty, wiele alfabetów i łamanie tekstu
Układ CSS Grid
Układ Flexbox
Gradienty, tekstury i kadrowanie
Cienie elementów i tekstu
Tryby mieszania warstw
Maski i krycie grup
Rozmycie, tło i filtry koloru
Wygładzanie krawędzi
Osiem rodzajów przejść
Rozmycie ruchu
Ślady ruchu
Rozbłyski światła
Animacje Lottie
Animacje Rive i maszyny stanów
Modele glTF i GLB
Materiały, światła i tekstury wideo
Skia i shadery SkSL
Obliczenia na GPU
Własne shadery i testy sprzętowe
Obrazy i zasoby osadzone
Dekodery PNG, JPEG i GIF w Rattle
Wideo, przycinanie i skalowanie
Odtwarzanie wstecz i pętle
Dźwięk z pliku wideo
Miksowanie i regulacja głośności
Zmiana tempa dźwięku
Widmo i animacje reagujące na dźwięk
Analiza rytmu i głośności
Napisy VTT, SRT i czasy słów
Dzielenie napisów na strony
Transkrypcja lokalna
Eksport z przezroczystością
Kontenery i kodeki wideo
Obrazy, sekwencje i surowe piksele
RF64 i integracja z libav
Zakresy klatek i ułamkowy klatkaż
Równoległy eksport i wznawianie
Równoległe przygotowanie HTML
Diagnostyka z numerem wiersza
Pakowanie projektu z zasobami
Wymiana montażu przez OpenTimelineIO
WebAssembly i przewijanie
WebCodecs, React i element HTML
Podgląd Studio i inspektor
Edycja osi czasu i kolejka eksportu
SDK JavaScript, Python i Rust
Narzędzia MCP
Ocena nagrań i różnice klatek
Automatyczne korekty układu
Lokalny podział pracy
AWS Lambda i Google Cloud Run
Metryki, ślady i podpisane żądania
Izolacja serwera w Dockerze
Paczki dystrybucyjne""".splitlines()


def table(file, pattern):
    return [[item.strip().replace(chr(96),'') for item in row.split('|')[1:-1]]
            for row in (DOC/file).read_text().splitlines() if re.match(pattern,row)]


def picture(a,b,second,size):
    # Extract frames from existing QA exports. No network or project evaluation.
    def frame(paths,filters):
        cmd=['ffmpeg','-v','error']
        for f in paths:
            cmd+=['-ss',str(second),'-i',str(f)]
        cmd+=['-filter_complex',filters,'-frames:v','1','-c:v','png',
              '-compression_level','8','-f','image2pipe','pipe:1']
        data=subprocess.check_output(cmd,timeout=45)
        if data[1:4]!=b'PNG':
            raise ValueError('FFmpeg with PNG support required')
        return 'data:image/png;base64,'+base64.b64encode(data).decode()
    scale='scale='+size+':flags=lanczos,format=rgb24'
    diff='[0:v]format=gbrp[a];[1:v]format=gbrp[b];[a][b]blend=all_mode=difference,lutrgb=r=val*5:g=val*5:b=val*5,'
    return dict(reference=frame([a],scale),candidate=frame([b],scale),heat=frame([a,b],diff+scale),time=second)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--refresh-frames',action='store_true',help='Use paired demo and portrait QA videos under build/')
    args=parser.parse_args()
    metrics=json.loads((DOC/'measurements.json').read_text())
    hf=table('HYPERFRAMES.md',r'^\| [a-z-]+ \| (obie|0\.10\.57) \|')
    zc=table('PARITY.md',r'^\| \d+ \|')
    assert len(hf)==57 and len(zc)==len(NAMES)==76
    assert all(len(row)==5 for row in hf+zc)
    assert len([r for r in hf if r[1]=='obie'])==49
    assert collections.Counter(r[2] for r in hf)=={'Własne':11,'Część':17,'Oficjalne':20,'Usługa':9}
    for i,row in enumerate(zc):
        row.append(NAMES[i])
        row[4]=re.sub(r'\[([^]]+)\]\([^)]+\)',r'\1',row[4])
    symbols=[]
    with (DOC/'symbols.csv').open() as f:
        for r in csv.DictReader(f):
            symbols.append([r[key] for key in ['symbol','module','file','line','related_workflow_ids','hf_subsystem','workflow_test']])
    assert len(symbols)==metrics['reference']['indexedDeclarations']
    dest=DOC/'porownanie.html'
    if args.refresh_frames or not dest.is_file():
        shots={
            'demo':picture(BUILD/'showcase/demo-reference.mp4',BUILD/'rattle-demo.mp4',1.5,'960:540'),
            'portrait':picture(BUILD/'portrait-reference.mp4',BUILD/'portrait-fast.mp4',12.5,'432:768')
        }
    else:
        # Public clones can regenerate the table without the original videos.
        old=dest.read_text()
        match=re.search(r'<script id="frames" type="application/json">(.+?)</script>',old)
        if not match:raise ValueError('No embedded QA frames. Use --refresh-frames.')
        shots=json.loads(match.group(1))
    def encode(value):
        return json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False).replace('<',r'\u003c')
    doc=(ROOT/'tools/report-template.html').read_text()
    doc=doc.replace('__QA_DATA__',encode(dict(metrics=metrics,hf=hf,zc=zc,symbols=symbols)))
    doc=doc.replace('__QA_FRAMES__',encode(shots))
    assert '__QA_' not in doc and not re.search(r'(/Users/|/root/hf|sk[_]live[_])',doc)
    dest.write_text(doc)
    print('Report:',len(hf),'commands,',len(zc),'workflows,',len(symbols),'declarations,',len(doc.encode()),'bytes')


if __name__=='__main__':
    main()
