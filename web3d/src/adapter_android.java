package com.firsttouchgames.fts15.web3d;

/*
 * Puente entre libFTS15.so (nativo, armeabi-v7a) y la vista WebGL2.
 * ---------------------------------------------------------------------------
 * Copiar a: smali/com/firsttouchgames/fts15/web3d/FtsWebBridge.smali
 * (o a la carpeta java/ si algún día el proyecto se migra a Gradle).
 *
 * No se engancha a nada: recibe empujones desde el nativo. Equiposk23.cpp
 * sólo necesita llamar a los métodos estáticos de abajo con la misma firma.
 *
 * Regla de oro: esto NO se puede llamar desde el hilo de render del juego.
 * addJavascriptInterface / evaluateJavascript exigen el hilo de UI; por eso
 * los datos se guardan en un campo volátil y la vista los recoge a 60 Hz.
 *
 * Estado: esqueleto listo para compilar, SIN probar en dispositivo.
 */

import android.content.Context;
import android.graphics.Color;
import android.os.Build;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

public final class FtsWebBridge {

    private static final String TAG = "FtsWeb3D";
    public static final String ASSET = "web3d/fts15_webgl.html";   // assets/web3d/...

    /** Estado más reciente empujado por el nativo. Volátil: lo lee el hilo de UI. */
    private static volatile String pending = null;
    private static volatile FtsWebBridge instancia = null;

    private final WebView web;
    private boolean listo = false;

    private FtsWebBridge(WebView web) { this.web = web; }

    /* ------------------------------------------------------------------ nativo */

    /** Crea (una vez) la vista y la añade encima del juego. Llamar desde el hilo de UI. */
    public static synchronized FtsWebBridge attach(Context ctx, ViewGroup raiz, int ancho, int alto) {
        if (instancia != null) return instancia;

        WebView web = new WebView(ctx);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);                 // el motor usa localStorage? no, pero evita fallos raros
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);    // el HTML va en assets: sin caché que invalide
        if (Build.VERSION.SDK_INT >= 21) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }
        // WebGL2 necesita aceleración por hardware; si el juego ya usa GL, comparte contexto GL.
        web.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        web.setBackgroundColor(Color.TRANSPARENT);

        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return true;                          // sin navegación: es una vista embebida
            }
            @Override public void onPageFinished(WebView v, String url) {
                Log.i(TAG, "motor cargado: " + url);
            }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                Log.e(TAG, "el render process murió (sin memoria?): se retira la vista");
                if (v.getParent() instanceof ViewGroup) {
                    ((ViewGroup) v.getParent()).removeView(v);
                }
                v.destroy();
                instancia = null;
                return true;                          // no tumbes la app del juego
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(android.webkit.ConsoleMessage m) {
                Log.i(TAG, m.message() + " @" + m.lineNumber());
                return true;
            }
        });

        web.addJavascriptInterface(new ObjetoPuente(), "FtsAndroid");
        web.loadUrl("file:///android_asset/" + ASSET);

        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(ancho, alto);
        raiz.addView(web, lp);

        instancia = new FtsWebBridge(web);
        return instancia;
    }

    /** ¿Hay vista puesta? */
    public static boolean activo() { return instancia != null; }

    /** Quita la vista (por ejemplo al cerrar el menú o al volver al HUD del juego). */
    public static synchronized void detach() {
        FtsWebBridge b = instancia;
        instancia = null;
        if (b == null) return;
        ViewGroup padre = (ViewGroup) b.web.getParent();
        if (padre != null) padre.removeView(b.web);
        b.web.destroy();
    }

    /**
     * Empuja un estado ya en JSON (construido en el nativo). No bloquea:
     * sólo deja el string listo y avisa a la vista.
     * Llamable desde cualquier hilo.
     */
    public static void pushState(String json) {
        if (json == null || json.isEmpty()) return;
        pending = json;
        FtsWebBridge b = instancia;
        if (b != null) b.recoger();
    }

    /** Atajo: un evento suelto (gol, patada, bote, lluvia). */
    public static void pushEvent(String nombre, float x, float z, float fuerza) {
        try {
            JSONObject o = new JSONObject();
            o.put("t", "fts");
            o.put("v", 1);
            o.put("type", "evento");
            o.put("nombre", nombre);
            JSONObject d = new JSONObject();
            d.put("x", x); d.put("z", z); d.put("fuerza", fuerza);
            o.put("datos", d);
            pushState(o.toString());
        } catch (Exception e) { Log.e(TAG, "pushEvent: " + e); }
    }

    /** Construye el JSON de estado sin depender de org.json desde C++ (se llama poco). */
    public static String estadoJSON(float[] jugadores, int n, float bx, float by, float bz,
                                    float bvx, float bvy, float bvz, boolean lluvia, float viento) {
        try {
            JSONObject raiz = new JSONObject();
            raiz.put("t", "fts"); raiz.put("v", 1); raiz.put("type", "state");
            JSONObject st = new JSONObject();
            JSONObject bal = new JSONObject();
            bal.put("x", bx); bal.put("y", by); bal.put("z", bz);
            bal.put("vx", bvx); bal.put("vy", bvy); bal.put("vz", bvz);
            st.put("ball", bal);
            JSONArray ps = new JSONArray();
            for (int i = 0; i < n && i * 6 + 5 < jugadores.length; i++) {
                JSONObject p = new JSONObject();
                p.put("i", i);
                p.put("x", jugadores[i * 6]); p.put("z", jugadores[i * 6 + 1]);
                p.put("dir", jugadores[i * 6 + 2]); p.put("spd", jugadores[i * 6 + 3]);
                p.put("team", (int) jugadores[i * 6 + 4]); p.put("y", jugadores[i * 6 + 5]);
                ps.put(p);
            }
            st.put("players", ps);
            JSONObject env = new JSONObject();
            env.put("rain", lluvia); env.put("wind", viento);
            st.put("env", env);
            raiz.put("state", st);
            return raiz.toString();
        } catch (Exception e) {
            Log.e(TAG, "estadoJSON: " + e);
            return null;
        }
    }

    /* ------------------------------------------------------------------- UI */

    /** Toma el último estado y lo manda a la página. Sólo hilo de UI. */
    private void recoger() {
        String s = pending;
        if (s == null || !listo) return;
        pending = null;
        try {
            // Se llama a la función del puente, no se hace eval de datos.
            web.evaluateJavascript("window.FTS15 && window.FTS15.recibir ? window.FTS15.recibir(" + s + ") : null", null);
        } catch (Exception e) {
            Log.e(TAG, "recoger: " + e);
        }
    }

    /** API expuesta a la página como window.FtsAndroid */
    private final class ObjetoPuente {
        @JavascriptInterface
        public void listo() {
            instancia.listo = true;
            Log.i(TAG, "la página avisa: motor listo");
        }

        @JavascriptInterface
        public String version() { return "1"; }

        @JavascriptInterface
        public void log(String msg) { Log.i(TAG, msg); }
    }
}
