# Motor WebGL2 adaptado a FTS15

Estado: **motor original intacto + capa de conexión con el juego**. El pasto, el
campo, la lluvia y el agua son los mismos shaders que ya tenías; lo nuevo es cómo
el motor recibe el estado del juego en vez de la demo aleatoria.

```
web3d/
├── pasto_fts15.html          copia limpia de tu archivo (sin la inyección de Cloudflare)
├── build.py                  une src/ → dist/fts15_webgl.html (un solo archivo)
├── dist/fts15_webgl.html     entregable: 42 KB, sin red, para WebView o navegador
├── src/
│   ├── engine.js             tu motor (pasto_webgl.html) + API window.__FTS15__
│   ├── shaders.js            los 8 programas GLSL verbatim (para verificar el bundle)
│   ├── bridge.js             capa FTS15: estado del juego, cámara, partículas
│   └── adapter_android.java  vista WebView + puente JNI (esqueleto)
├── test/bridge.test.mjs      11 pruebas con node --test (sin navegador)
└── docs: docs/web3d_motor.md
```

## Compilar y probar

```bash
python3 web3d/build.py          # genera dist/fts15_webgl.html
python3 web3d/build.py --check  # falla si dist/ está desactualizado
node --test web3d/test/bridge.test.mjs
```

Abrir `web3d/dist/fts15_webgl.html` en el móvil funciona sin servidor (todo va
dentro del archivo). Parámetros de URL: `?hud=0` oculta el HUD y el panel.

## Qué cambia respecto a tu archivo

1. **Nada del render.** Los 8 shaders y la geometría del ramillete van byte por byte;
   `build.py` aborta si detecta que `shaders.js` y `engine.js` se desincronizan.
2. **`window.__FTS15__`**: acceso al estado (`S`, `Q`, `ACT`, `BAL`), `setNpc`,
   `setCamera` y las tres funciones de partículas.
3. **`NPC_SIM`**: el motor deja de mover los 22 actores y el balón cuando el juego
   manda estado. Sin esto se veía un tirón (la demo peleando con el juego).
4. **`src/bridge.js`**: valida todo lo que llega (números, ids repetidos, NaN),
   suaviza el movimiento, dispara pisadas/impactos y **devuelve el control a la
   demo si el juego deja de enviar durante 1 s**.

## Protocolo (máx. 60 Hz, ~1 KB por tick)

```js
// hacia el motor
{ t:"fts", v:1, type:"intro" }                                  // empieza a mandar
{ t:"fts", v:1, type:"state", state:{
    ball:{x,y,z,vx,vy,vz},
    players:[{i,x,z,dir,spd,team,y}],                            // i = 0..21 (índice de ACT)
    env:{rain,wind,time},
    settings:{N,H,C,preset},                                     // opcional
    camera:{yaw,pitch,dist,auto}                                 // opcional
}}
{ t:"fts", v:1, type:"evento", nombre:"gol|patada|bote|lluvia", datos:{x,z,fuerza} }
{ t:"fts", v:1, type:"bye" }                                     // deja la escena limpia

// desde el motor hacia arriba (aviso de que está listo)
{ t:"fts", v:1, type:"intro", listo:true, motor:"webgl2", version:1 }
```

Transportes aceptados, en este orden: `postMessage` (iframe/WebView),
`BroadcastChannel("fts15")` y `window.__FTS15_PUSH__(estado)` en la misma página.

Límites que aplica el saneado: `x ±60`, `z ±80`, `y 0..40`, `spd 0..12`,
`N 5 000..1 000 000`, `H 0.05..0.45`, `C 20..160`. Fuera de rango se recorta; no se
rechaza el tick completo.
