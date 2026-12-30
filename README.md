# Forgia · Diario palestra

PWA mobile first in italiano. Conserva una copia locale e può sincronizzare l'archivio privato tramite API Vercel e Upstash Redis.

## Avvio in locale

Dalla cartella del progetto avvia un server statico:

```sh
python3 -m http.server 8000
```

Apri `http://localhost:8000` nel browser. La prima visita va fatta con connessione per caricare e memorizzare l’interfaccia; poi il service worker conserva i file essenziali per l’uso offline.

## Installazione su iPhone

Per installarla come PWA su iPhone, pubblica questi file su un hosting statico con HTTPS. Apri l’indirizzo HTTPS in Safari, tocca **Condividi** e scegli **Aggiungi alla schermata Home**. Apri l’app una volta con connessione prima di usarla offline.

Un server locale HTTP è utile per provare l’app sul computer. Per l’installazione PWA su iPhone serve un indirizzo HTTPS raggiungibile dal telefono.

## Dati e privacy

- Schede, esercizi, allenamenti, misurazioni e calendario sono mantenuti in IndexedDB e sincronizzati con Upstash quando l'app è pubblicata su Vercel e configurata.
- L'API usa `SYNC_PASSWORD` per proteggere l'archivio e le variabili server `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` per collegarsi a Upstash. Non inserire mai le credenziali Upstash nel codice.
- Ogni dispositivo chiede la password di sincronizzazione una volta per sessione del browser. Se il cloud contiene già dati, questi vengono caricati all'apertura e diventano la copia locale corrente. Se il cloud è vuoto, l'app propone di caricare l'archivio locale.
- Le modifiche vengono salvate prima localmente e poi inviate al cloud. Se una sincronizzazione fallisce, l'app conserva una nota locale e al successivo avvio chiede se inviare quelle modifiche o riprendere i dati cloud.
- Usa **Esporta backup JSON** nella barra superiore o nella panoramica per conservare o trasferire lo storico. **Importa scheda o backup** accetta un backup Forgia (con conferma prima della sostituzione) oppure una scheda con `programma` e `sedute`; per il file palestra configurato aggiunge le sedute datate allo storico senza duplicare una scheda già presente.
- Il service worker memorizza i file dell’app per l’accesso offline. Non salva dati personali nella cache.
- La PWA non si collega ad Apple Salute o HealthKit.

## Registrazione

Nel campo serie usa valori separati da virgola, per esempio `12x30kg, 10x35kg, 8x40kg`. Sono accettati anche `12xBW`, `10xassistita`, `45s` e `1km`. Il grafico confronta il carico della serie più pesante di ogni sessione; i dettagli di tutte le serie restano nello storico.

Per creare una scheda, inserisci una riga per esercizio con il formato `modulo | nome | serie | ripetizioni | recupero | note | variante`. Le informazioni dopo il nome sono facoltative.
