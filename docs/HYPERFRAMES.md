# HF Zero a oficjalny Hyperframes

HF Zero otwiera projekt Hyperframes z pliku index.html. Skrypty GSAP i oś czasu nadal są częścią HTML. Do podstawowego renderowania wystarczają lokalny pakiet HF Zero, Node lub Bun oraz FFmpeg. Nie trzeba zmieniać projektu na JSX.

## Pierwszy eksport z istniejącego projektu

Zainstaluj Git, Node.js 22.22 lub nowszy, pnpm, stabilny Rust i FFmpeg z `ffprobe`, `libx264` oraz AAC. Poniższe polecenia pobierają kod i budują przenośny silnik CPU. Na Linuksie możesz też wybrać [kompilację w Rattle](../README.md#use-the-source-checkout).

```sh
git clone https://github.com/janekkruczkowski/hf-zero.git
cd hf-zero
pnpm install --frozen-lockfile
pnpm build:portable
pnpm hfz doctor
pnpm hfz render example -o demo.mp4
pnpm hfz compat "/ścieżka/do/projektu"
pnpm hfz render "/ścieżka/do/projektu" -o film.mp4 --compat auto
```

Podaj folder zawierający `index.html` albo sam plik HTML. Wybierz nową nazwę pliku wynikowego. W odpowiedzi pole `backend` wskazuje użyty silnik. Jeśli chcesz korzystać tylko z lokalnego renderera bez przeglądarki, sprawdź, czy `compat` zwraca `native`, i pomiń `--compat auto`.

Możesz też dodać sam pakiet w innym projekcie z plikiem `package.json`. Poniższy przykład zakłada, że właśnie w tym projekcie masz `index.html`.

```sh
pnpm add /ścieżka/do/hf-zero/build/dist/hf-zero-0.1.0.tgz
pnpm exec hfz render . -o film.mp4
```

## Jak wybrać silnik

W katalogu z repozytorium uruchom poniższe polecenia. Przy instalacji z archiwum pakietu używaj `pnpm exec hfz` zamiast `pnpm hfz`.

```sh
pnpm hfz compat ./projekt
pnpm hfz render ./projekt -o film.mp4 --compat auto
pnpm hfz snapshot ./projekt --at 0,1.5,3 --no-end -o kadry
```

| Wynik compat | Dalsze działanie |
| --- | --- |
| native | Lokalny silnik. Dla obsługiwanych projektów bez uruchamiania Chrome. |
| browser | Lokalny Chrome do układu lub malowania, np. dla clip-path z odwołaniem do zewnętrznego SVG i dla pseudoelementów. |
| hyperframes | Oficjalny renderer, np. przy Three.js, Anime.js, wtyczkach GSAP, specjalnych łańcuchach efektów i adapterach czasu. |
| error | Popraw brak zasobu lub rozdziel niestandardowe warstwy i funkcje wymagające zewnętrznego środowiska. |

Skaner wykrywa cechy statycznie. Sprawdza też lokalne arkusze, podkompozycje i importy JS. Nie uruchamia skryptów projektu. Dynamicznie zbudowany DOM, importy z obliczoną ścieżką, pomiar tekstu i zewnętrzny stan mogą zmienić wynik. Przy krytycznych ujęciach porównaj konkretne klatki. Zwykłe renderowanie domyślnie pozostaje w trybie native. Przełączenie na inny silnik wymaga `--compat auto`, `--compat browser` albo `--compat hyperframes`. Użyty backend jest podany w wyniku.

Do trybu browser ustaw `CHROME` lub `--chrome`. Oficjalny tryb korzysta z programu `hyperframes` w PATH, lokalnej zależności albo ścieżki `HYPERFRAMES`. Uruchamia kopię projektu w katalogu tymczasowym. Może korzystać z sieci. W tym trybie nie obowiązują wyniki wydajności renderera natywnego.

## Po co zostaje JavaScript i kiedy uruchamia się Chrome

Na przykładzie animowanego czatu wygląda to tak. Skrypt tworzy dymki po załadowaniu fontów. Odczytuje ich wysokości i ustala, o ile trzeba przesunąć rozmowę. Na każdą kolejną klatkę GSAP wylicza pozycję i przezroczystość. Przy 30 klatkach na sekundę stan w klatce 15 odpowiada połowie pierwszej sekundy.

1. **JavaScript i GSAP** wykonują logikę projektu. HF Zero udostępnia skryptom potrzebną część DOM. Rozpoznane pliki GSAP obsługuje przez zależność w wersji 3.13.0, także gdy HTML wskazuje inną wersję. Własne wtyczki lub zależność od zachowania pełnej przeglądarki wymagają osobnego sprawdzenia.
2. **HF Zero** oblicza układ, mierzy akapity, przygotowuje tekstury i zapisuje polecenia rysowania w formacie HFZ1. Może ponownie użyć wyglądu dymka, którego treść się nie zmieniła. Zmienia się wtedy tylko położenie. Przygotowany wcześniej strumień wizualny HFZ1 można odtworzyć bez wykonywania JavaScriptu.
3. **Kompozytor** składa piksele. Na Linuksie można wybrać procesor i silnik napisany w Rattle albo kartę graficzną, na przykład przez OpenCL. GPU obsługuje własne polecenia HF Zero. Sam wybór GPU nie zapewnia stronie środowiska WebGL.
4. **FFmpeg** otrzymuje obraz i dźwięk. Zapisuje je w pliku wynikowym. W teście L4 składała warstwy, a CPU kodował H.264. NVENC jest osobnym wyborem.

**Three.js** to biblioteka JavaScript do grafiki 3D. Jeśli strona samodzielnie tworzy `THREE.WebGLRenderer`, oczekuje kontekstu WebGL, programów cieniujących, tekstur i obsługi własnej sceny. Opcja `--compat auto` przekazuje taki projekt oficjalnemu Hyperframes. Osobną możliwością jest opisanie modelu `.glb` jako [warstwy 3D HF Zero](EXTENSIONS.md), o ile wystarcza jej zakres funkcji.

**Przełączenie dotyczy całego eksportu.** Jeden fragment Three.js może skierować cały film do oficjalnego narzędzia. Przy prostym HTML wymagającym pseudoelementów lub specyficznego układu CSS HF Zero może poprosić lokalny Chrome o obraz i samodzielnie doprowadzić eksport do końca. Jeśli takie funkcje wystąpią w projekcie z podkompozycjami, raport może zawierać `NESTED_BROWSER`. Oficjalny renderer zarządza wtedy również czasem i ładowaniem podkompozycji. W trybie domyślnym błąd podczas wykonywania skryptu kończy zadanie. HF Zero nie uruchamia po cichu drugiego renderu.

W praktyce uruchom `pnpm hfz compat ./projekt` i przeczytaj `route` oraz `findings`. Następnie sprawdź `backend` w wyniku rzeczywistego eksportu. `route: native` i `backend: opencl` mogą występować równocześnie. Pierwsze pole mówi, kto obsłuży HTML, a drugie, kto narysował klatki. Aby wymagać fizycznego GPU z OpenCL, użyj poniższego polecenia.

```sh
pnpm hfz render ./projekt -o gpu.mp4 --fps 30 --crf 16 --compat native --backend opencl --hardware --json
```

## Rzeczywisty projekt na Modalu

Sprawdziliśmy jeden pionowy film 1080 × 1920 z dynamicznymi dymkami, maską, powiększanym rozmytym zdjęciem i muzyką. Wczesny prototyp zatrzymała się na błędnym pomiarze wysokości (`NaNpx`). Po poprawkach w późniejszym prototypie oryginalny HTML przeszedł całą drogę natywną. Każdy wariant wykonaliśmy trzy razy w zmiennej kolejności na tej samej maszynie z L4, ośmioma rdzeniami CPU i 16 GiB RAM. Tabela pokazuje mediany od uruchomienia polecenia do zamknięcia MP4.

| Fragment | Hyperframes 0.10.57 | HF Zero przez Node | HF Zero bezpośrednio do FFmpeg | Stosunek czasów |
| --- | ---: | ---: | ---: | ---: |
| 4 s, 120 klatek | 14,24 s | 6,69 s | 5,83 s | 2,44× |
| 49,33 s, 1480 klatek | 56,03 s | 49,12 s | 24,12 s | 2,32× |

Przy stawce 1,2464 USD za godzinę oznacza to **19,40 USD i 8,35 USD za 1000 podobnych eksportów**, bez uruchomienia kontenera, przesyłania plików, licencji i kredytów. To wyliczenie ze stawek. Rachunek za serię prób zawiera także kontrole i diagnostykę.

**Dlaczego przy dłuższym filmie zysk bywa mniejszy?** Uruchomienie przeglądarki zajmuje czas raz na proces. Przy dużej liczbie klatek liczą się przede wszystkim powtarzane operacje. W tym filmie między kompozytorem a enkoderem przepłynęło 12,28 GB surowego obrazu. Usunięcie dodatkowego przepisywania tych danych przez Node skróciło medianę o 25,00 s. Wszystkie sześć pełnych MP4 z obu wariantów GPU HF Zero było identycznych bajt po bajcie. Przy innym filmie najwięcej może kosztować dekodowanie wideo, ponowny układ tekstu albo kodowanie. Początek rozmowy ma mniej treści, więc porównanie fragmentu i całego filmu pokazuje też wpływ złożoności sceny.

Tryb `transfer: direct` działa automatycznie dla sekwencyjnego eksportu H.264 do MP4 w Node na macOS i Linuksie z natywnym programem rysującym. Śledzenie postępu przez funkcję zwrotną, wznawianie, wiele procesów, HLS i Wasm używają transportu buforowanego. Zmienna `HFZ_DIRECT_PIPE=0` pozwala powtórzyć próbę kontrolną.

**Jakość** oceniliśmy na pierwszych pełnych eksportach. Każda z 1480 klatek ma ten sam czas prezentacji w obu plikach. Średnie SSIM wyniosło 0,973422, VMAF 51,72, a zbiorczy PSNR 27,10 dB. Najniższe SSIM przypadło na klatkę 941 (31,367 s), gdzie przesuwają się litery w dymkach. Najniższy VMAF wystąpił w klatce 1302 (43,400 s), gdzie widać różnicę grubości liter. Zgodność czasu nie gwarantuje identycznego obrazu. W pięciu oknach dźwięku przesunięcie wyniosło 0 ms. Po dekodowaniu ścieżka HF Zero była o 11 ms krótsza.

[Pełne dane liczbowe](field-benchmark.json) · [CSV z każdą klatką](field-frames.csv) · [Instrukcja własnego testu na Modalu i raportu offline](BENCHMARKS.md#compare-your-project-on-modal)

## Dobór fontów na Linuksie i Macu

Profil domyślny `auto` korzysta na Linuksie z Liberation Sans, jeśli font jest zainstalowany. Dla podstawowych odmian Inter, Montserrat, Outfit i Roboto dobiera warianty 400, 700 lub 900, zgodnie z osadzonymi fontami Hyperframes 0.10.57. Na Macu pozostaje dotychczasowe zachowanie. Zmienna `HFZ_FONT_PROFILE=extended` pozwala wymusić wcześniejszy sposób doboru fontów. Zmiana dotyczy natywnego renderowania.

Aby na Macu sprawdzić, jak w przybliżeniu będzie wyglądać film skierowany na Linuksa, włącz profil `linux`. W przypadku braku Liberation Sans silnik szuka Arial. Dla możliwie wiernego podglądu używaj tych samych plików fontów co na serwerze.

```sh
HFZ_FONT_PROFILE=linux pnpm hfz render ./projekt -o podglad-linux.mp4 --fps 30
```

W [dodatkowym teście typografii](TYPOGRAPHY.md) na lokalnym Debianie z odtwarzaniem na Metal średnie SSIM względem wzorca z Modala wzrosło z 0,9734 do 0,9917, a VMAF z 51,69 do 81,13. Nadal widać różnice na planszy końcowej. Dla ścisłej zgodności wybierz `--compat hyperframes` w środowisku referencyjnym.

## Które rzeczy nadal się różnią

- Natywny silnik obsługuje warstwy graficzne, tekst, część CSS, Grid, Flexbox, GSAP, podstawowe Web Animations i elementy Canvas 2D. Istnieją różnice w układzie zwykłego dokumentu, dostępnych fontach i efektach SVG. Dokładność zależy od konkretnej strony.
- Dowolne shadery WebGL lub WebGPU inicjowane przez stronę, pełny runtime Three.js, funkcje adapterów zewnętrznych i kompozycje wymagające pełnego zachowania DOM należy kierować do odpowiedniego środowiska. Własne shadery HF Zero mają interfejs WGSL lub OpenCL.
- Wbudowane wyjście ma bazę RGBA8. Kodowanie do 10 bitów nie odtwarza całego toru HDR. Skalowanie w HF Zero używa gotowego rastra. Oficjalny Hyperframes może rysować ponownie w innym devicePixelRatio.
- `--workers auto` w natywnym HF Zero zachowuje strumieniowy pojedynczy proces. Konkretna liczba włącza równoległy podział. Presety jakości i formaty JSON różnią się od oficjalnych. Zakresy klatek w HF Zero są prawostronnie otwarte.
- Standardowe skróty `-o`, `-f`, `-c`, `-w`, `--variables`, `--variables-file`, `--batch`, `--start` i `--end` mają lokalne odpowiedniki. Do usprawnienia migracji służą `--format png-sequence`, `--format hls`, `--prores-profile`, `--keyframe-interval`, `--video-bitrate`, `--max-bitrate` i `--buffer-size`. Ustawienia sieciowe, publikacja i wszystkie flagi producenta HeyGen nie są przekazywane automatycznie.
- Oficjalny projekt może używać zdalnych zasobów. Aby zachować HTML bez zmian przy pracy offline, umieść obok niego `hfz.assets.json` z mapą adresów na względne nazwy istniejących plików, np. `{"https://example.org/paper.png":"assets/paper.png"}`. Podstawowa ścieżka nie pobiera ich w tle.

## Co działa bez zmian w HTML

- Wpisy `data-start="intro + 0.5"` i `data-start="intro - 0.25"` wyznaczają czas względem końca klipu. Działają łańcuchy odwołań w tym samym pliku. Przy brakującym czasie trwania program korzysta z końca osi GSAP lub ostatniego klipu.
- Obsługiwane są lokalne zasoby, osadzone SVG, klipy audio i wideo, zmienne, podkompozycje oraz ścieżki GSAP. Dla Tailwind 4 dostępny jest lokalny kompilator. `clip-path` obsługuje okrąg, elipsę, wielokąt, prostokąt i ścieżkę SVG. Działają też gradientowe maski i napisy.
- Można użyć typowej inicjalizacji `lottie.loadAnimation` z lokalnym JSON-em. Warstwy Rive, glTF, Skia i filtry HF Zero wymagają osobnego znacznika [opisanego w dokumentacji](EXTENSIONS.md). Własne elementy HF Zero nie są częścią standardowego Hyperframes.
- `hfz html projekt.tsx -o index.html` jest opcjonalnym narzędziem do przygotowania szablonu. Zwykły projekt Hyperframes od razu trafia do `hfz render`.

## Co sprawdziłem

Na oryginalnych szablonach z obu zainstalowanych paczek porównałem sześć kadrów 1920 × 1080 z oficjalnymi zrzutami Hyperframes. Wartość SSIM bliższa 1 oznacza większe podobieństwo. Test obejmował też 12 klatek MP4 z AAC. W szablonach z polami na media wstawiłem sygnały testowe. Dla starszego warm-grain użyłem lokalnej kopii [tekstury wskazanej w szablonie](https://www.transparenttextures.com/patterns/natural-paper.png). W nowszym wydaniu tekstura pochodzi z osadzonego SVG.

| Szablon i czas | 0.9.21 | 0.10.57 |
| --- | ---: | ---: |
| blank, 1 s | 0,999601 | 0,999592 |
| from-file, 0,5 s | 0,984462 | 0,984462 |
| warm-grain, 1 s | 0,987764 | 0,969353 |
| warm-grain, 3,5 s | 0,987828 | 0,972274 |
| warm-grain, 6 s | 0,989575 | 0,974053 |
| warm-grain, 10,2 s | 0,986931 | 0,970050 |

[Metoda i pomiary](BENCHMARKS.md) • [Kod testu](../tests/official.mjs) • [Interaktywny raport](porownanie.html)

## Wszystkie polecenia z obu wersji

Porównanie opiera się na wyniku `hyperframes --help` z [0.9.21](https://www.npmjs.com/package/hyperframes/v/0.9.21) i [0.10.57](https://www.npmjs.com/package/hyperframes/v/0.10.57) oraz [repozytorium Hyperframes](https://github.com/heygen-com/hyperframes). Pierwsza wersja odpowiada konfiguracji porównawczej na Modalu i zawiera 49 poleceń. Druga ma 57. Tabela dotyczy głównych zadań użytkownika, bez gwarancji wymienności każdej flagi. Przykłady używają nazwy zainstalowanego programu. Polecenia oficjalne i usługi HeyGen nie są uruchamiane przez HF Zero bez wyraźnego wyboru.

**Własne** oznacza lokalny odpowiednik podstawowego zadania. **Część** wskazuje różnice w funkcjach lub wymaganiach. **Oficjalne** pozostawia daną operację w narzędziach Hyperframes. **Usługa** oznacza czynność zależną od zewnętrznego konta lub platformy.

| Polecenie | Wersje | Obsługa | Przykład | Jak działa |
| --- | --- | --- | --- | --- |
| init | obie | Własne | `hfz init projekt` | Tworzy lokalny projekt HTML z animacją GSAP. Jeden przykład startowy. |
| add | obie | Oficjalne | `hyperframes add` | Pobieranie bloków z rejestru. |
| capture | obie | Oficjalne | `hyperframes capture` | Zapis strony internetowej do projektu. |
| catalog | obie | Oficjalne | `hyperframes catalog` | Przeglądanie biblioteki bloków. |
| preview | obie | Własne | `hfz preview projekt` | Lokalne Studio HF Zero, edycja osi czasu, podgląd, historia sesji i eksport. |
| play | 0.10.57 | Część | `hfz play projekt` | Otwiera serwer Studio. Lekki odtwarzacz HFZ1 jest też dostępny przez SDK. |
| present | obie | Oficjalne | `hyperframes present` | Tryb prezentera i synchronizacja z publicznością. |
| share | 0.10.57 | Usługa | `hyperframes share` | Recenzowanie wideo przez usługę HeyGen. |
| publish | obie | Usługa | `hyperframes publish` | Publikacja u HeyGen. W 0.10.57 nowe projekty kierowane są do share. |
| render | obie | Własne | `hfz render projekt -o film.mp4` | MP4, MOV, WebM, GIF, MKV, HLS i sekwencja PNG. Różnice w opcjach i HDR opisano powyżej. |
| open | obie | Oficjalne | `hyperframes open` | Otwiera aplikację desktopową HeyGen. |
| catch-up | obie | Oficjalne | `hyperframes catch-up` | Historia zmian w aplikacji desktopowej. |
| lint | obie | Część | `hfz lint projekt` | Próba kompilacji. Pełny zestaw reguł Hyperframes przez hfz stock-lint projekt. |
| check | obie | Część | `hfz check projekt` | Sprawdzenie generowania poleceń dla wszystkich klatek. Osobny audit bada układ i kontrast. |
| validate | obie | Część | `hfz validate projekt --browser` | Próba wykonania w Chrome. Oficjalna wersja 0.10.57 zaleca check. |
| beats | obie | Własne | `hfz beats muzyka.wav -o rytm.json` | Analiza pliku i czasy uderzeń. Schemat JSON jest własny. |
| audio | obie | Część | `hfz audio muzyka.wav` | Obwiednia, pasma, rytm i LUFS. Eksport ścieżki filmu przez hfz projekt audio mix.wav. |
| inspect | obie | Część | `hfz inspect projekt` | Próbkowanie układu, kolizji i kontrastu. Odwrotna kolejność argumentów zwraca metadane. |
| layout | 0.10.57 | Część | `hfz layout projekt` | Alias audytu projektu w HF Zero. |
| keyframes | obie | Część | `hfz keyframes projekt -o plansza.png --frames 6` | Plansza rzeczywistych klatek. Bez odtwarzania wszystkich uchwytów edytora. |
| snapshot | obie | Własne | `hfz snapshot projekt --at 0,1.5 -o kadry` | Wiele kadrów PNG, zakres czasu i liczba próbek. Brak części ustawień kadrowania i kamery. |
| media-treatment | obie | Oficjalne | `hyperframes media-treatment` | Zarządzanie łańcuchami efektów Hyperframes. |
| normalize-audio | obie | Część | `hfz normalize-audio a.wav -o wynik.wav --reference b.wav` | Dwuprzebiegowa normalizacja LUFS dla plików. Źródłowy HTML pozostaje bez zmian. |
| grade-compare | obie | Część | `hfz grade-compare projekt -o grade.png --variants style.json` | Zestawienie jasności, kontrastu, nasycenia i innych filtrów z pliku wariantów. |
| compare | obie | Własne | `hfz compare projekt -o plansza.png --variants warianty.json` | Podpisane kadry dla różnych parametrów i czasów. |
| diff | obie | Część | `hfz diff oryginal.mp4 wynik.mp4 roznice.png` | SSIM i PSNR dla pary filmów o wspólnych wymiarach, klatkażu i liczbie klatek. |
| measure | obie | Część | `hfz measure film.mp4` | Dekodowanie, jasność, zatrzymania obrazu, poziom dźwięku. Ograniczona analiza ruchu. |
| reverse | obie | Usługa | `hyperframes reverse` | Proces analizy i odtwarzania materiału w HeyGen. Ujemne tempo klipu jest osobną funkcją. |
| templates | obie | Usługa | `hyperframes templates` | Katalog stylów HeyGen. Pobrany lokalny HTML można sprawdzić przez compat. |
| info | obie | Własne | `hfz info projekt` | Wymiary, liczba klatek, parametry, warstwy i czas. |
| compositions | obie | Własne | `hfz compositions projekt` | Lista wpisów, zmiennych i zagnieżdżonych folderów w rejestrze HF Zero. |
| timeline | obie | Własne | `hfz timeline projekt` | Czasy, warstwy, blokady, grupy i parametry multimediów. |
| history | obie | Część | `hfz preview projekt` | Cofanie i ponawianie zmian w sesji Studio. Historia projektu HeyGen jest oddzielna. |
| docs | obie | Własne | `hfz docs hyperframes` | Lokalna dokumentacja. Dostępne też readme, parity i license. |
| benchmark | obie | Część | `hfz benchmark projekt` | Przepustowość przygotowania i odtworzenia klatek. Skrypt tools/baseline.py mierzy też pełny eksport. |
| browser | obie | Oficjalne | `hyperframes browser` | Instalowanie i zarządzanie Chrome. HF Zero potrafi użyć istniejącej przeglądarki. |
| doctor | obie | Własne | `hfz doctor` | Uruchamia miniaturowy test renderera, sprawdza FFmpeg, opcjonalne sterowniki i zależności. |
| clean | obie | Oficjalne | `hyperframes clean` | Czyszczenie danych właściwych dla Hyperframes. |
| upgrade | obie | Oficjalne | `hyperframes upgrade` | Sprawdzanie aktualizacji oficjalnego CLI. |
| update | obie | Oficjalne | `hyperframes update` | Aktualizacja oficjalnego narzędzia i skilli. |
| cloud | obie | Usługa | `hyperframes cloud` | Usługa renderowania HeyGen. HF Zero ma osobny mechanizm podziału pracy. |
| lambda | obie | Część | `hfz cloud-render projekt -o film.mp4 --provider lambda` | SDK, S3, obraz lub ZIP i zdalne fragmenty. Test na lokalnym emulatorze. |
| cloudrun | obie | Część | `hfz cloud-render projekt -o film.mp4 --provider cloudrun` | SDK, GCS, obraz i wywołania HTTP. Test na lokalnym emulatorze. |
| skills | obie | Oficjalne | `hyperframes skills` | Zarządzanie zestawami instrukcji dla agentów. |
| auto | 0.10.57 | Oficjalne | `hyperframes auto` | Automatyczny dobór ujęć i napisów na podstawie wypowiedzi. |
| media-use | 0.10.57 | Oficjalne | `hyperframes media-use` | Wyszukiwanie lub generowanie mediów i głosów. |
| figma | 0.10.57 | Oficjalne | `hyperframes figma` | Import komponentów i zasobów z konta Figma. |
| transcribe | obie | Część | `hfz transcribe plik.wav -o napisy.vtt --model model.bin` | Lokalny whisper.cpp i import istniejących napisów. Inny zestaw modeli. |
| models | obie | Oficjalne | `hyperframes models` | Zarządzanie modelami dostarczanymi przez HeyGen. |
| tts | obie | Oficjalne | `hyperframes tts` | Synteza mowy. Gotowe audio wchodzi do miksu HF Zero. |
| remove-background | obie | Oficjalne | `hyperframes remove-background` | Segmentacja i usuwanie tła. HF Zero przyjmuje już przygotowaną alfę. |
| auth | obie | Usługa | `hyperframes auth` | Konto i dane uwierzytelniające HeyGen. |
| billing | obie | Usługa | `hyperframes billing` | Rozliczenia i plany HeyGen. |
| usage | 0.10.57 | Usługa | `hyperframes usage` | Pozostały limit wybranego dostawcy narzędzi AI. |
| feedback | obie | Usługa | `hyperframes feedback` | Kanał opinii dla zespołu HeyGen. |
| telemetry | obie | Oficjalne | `hyperframes telemetry` | Ustawienia analityki HeyGen. W HF Zero własne ślady OTLP włącza się jawnie. |
| memory | 0.10.57 | Oficjalne | `hyperframes memory` | Pamięć preferencji agentów w ekosystemie Hyperframes. |
