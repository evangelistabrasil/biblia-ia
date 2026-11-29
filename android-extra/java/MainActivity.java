package __PACOTE__;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VozPlugin.class); // busca por voz (android-extra/java/VozPlugin.java)
        guardarToqueDoWidget(getIntent());
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onNewIntent(Intent intent) {
        guardarToqueDoWidget(intent);
        super.onNewIntent(intent);
    }

    @Override
    public void onPause() {
        super.onPause();
        // O app grava os próximos versículos ao sair; atualiza o widget agora e de novo em seguida.
        VersiculoWidget.atualizarTodos(this);
        final android.content.Context app = getApplicationContext();
        new Handler(Looper.getMainLooper()).postDelayed(() -> VersiculoWidget.atualizarTodos(app), 3000);
    }

    /** Tocou no widget: deixa o número do versículo para o app (JavaScript) abrir o capítulo. */
    private void guardarToqueDoWidget(Intent intent) {
        if (intent == null || !intent.hasExtra(VersiculoWidget.EXTRA_VERSO)) return;
        int verso = intent.getIntExtra(VersiculoWidget.EXTRA_VERSO, -1);
        intent.removeExtra(VersiculoWidget.EXTRA_VERSO);
        if (verso < 0) return;
        getSharedPreferences(VersiculoWidget.PREFS, MODE_PRIVATE).edit()
                .putString("abrir_vdia", String.valueOf(verso)).commit();
    }
}
