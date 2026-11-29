package __PACOTE__;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.speech.RecognizerIntent;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;

/**
 * Busca por voz sem pedir permissão de microfone: abre a janelinha de voz do próprio
 * celular (serviço de voz do Google) e devolve só o texto reconhecido para o app.
 * Quem escuta é o serviço do sistema; o app nunca acessa o microfone.
 *
 * JavaScript: Capacitor.Plugins.Voz.disponivel() -> { ok }
 *             Capacitor.Plugins.Voz.ouvir({ idioma: "pt-BR", aviso: "..." }) -> { texto }
 */
@CapacitorPlugin(name = "Voz")
public class VozPlugin extends Plugin {

    private Intent intencao(PluginCall call) {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("idioma", "pt-BR"));
        i.putExtra(RecognizerIntent.EXTRA_PROMPT, call.getString("aviso", "Fale o que você quer encontrar"));
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        return i;
    }

    @PluginMethod
    public void disponivel(PluginCall call) {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        boolean ok = !getContext().getPackageManager().queryIntentActivities(i, 0).isEmpty();
        JSObject r = new JSObject();
        r.put("ok", ok);
        call.resolve(r);
    }

    @PluginMethod
    public void ouvir(PluginCall call) {
        try {
            startActivityForResult(call, intencao(call), "voltouDaVoz");
        } catch (ActivityNotFoundException e) {
            call.reject("Este celular não tem o serviço de voz do Google.", "sem_servico");
        }
    }

    @ActivityCallback
    private void voltouDaVoz(PluginCall call, ActivityResult resultado) {
        if (call == null) return;
        String texto = "";
        Intent dados = resultado.getData();
        if (resultado.getResultCode() == Activity.RESULT_OK && dados != null) {
            ArrayList<String> lista = dados.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (lista != null && !lista.isEmpty() && lista.get(0) != null) texto = lista.get(0);
        }
        JSObject r = new JSObject();
        r.put("texto", texto);
        call.resolve(r);
    }
}
