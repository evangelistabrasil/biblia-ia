package __PACOTE__;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Widget "Versículo do dia" da tela inicial.
 *
 * O app (JavaScript) escolhe os versículos dos próximos 14 dias com a IA e grava em
 * SharedPreferences "CapacitorStorage", chave "vdia" (plugin @capacitor/preferences).
 * Se a pessoa ainda não abriu o app, usa a lista que vem junto (res/raw/vdia_padrao.json).
 *
 * Não roda nada em segundo plano: o Android chama este código a cada 3 horas e logo depois
 * da meia-noite (alarme simples, que espera o celular acordar). Não usa nenhuma permissão.
 */
public class VersiculoWidget extends AppWidgetProvider {

    public static final String EXTRA_VERSO = "vdia_i";
    static final String PREFS = "CapacitorStorage";

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        Versiculo v = versiculoDeHoje(ctx);
        for (int id : ids) {
            mgr.updateAppWidget(id, montar(ctx, v));
        }
        agendarMeiaNoite(ctx);
    }

    @Override
    public void onDisabled(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(intencaoAtualizar(ctx, new int[0]));
    }

    /** Chamado pelo app ao sair, para o widget já mostrar o que o app acabou de escolher. */
    public static void atualizarTodos(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, VersiculoWidget.class));
        if (ids == null || ids.length == 0) return;
        Versiculo v = versiculoDeHoje(ctx);
        for (int id : ids) {
            mgr.updateAppWidget(id, montar(ctx, v));
        }
    }

    // ------------------------------------------------------------------ dados

    static final class Versiculo {
        final String texto, ref;
        final int indice;
        Versiculo(String texto, String ref, int indice) { this.texto = texto; this.ref = ref; this.indice = indice; }
    }

    static Versiculo versiculoDeHoje(Context ctx) {
        String hoje = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
        try {
            SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String json = sp.getString("vdia", null);
            if (json != null) {
                JSONObject dia = new JSONObject(json).getJSONObject("dias").optJSONObject(hoje);
                if (dia != null) return new Versiculo(dia.getString("t"), dia.getString("ref"), dia.optInt("i", -1));
            }
        } catch (Exception ignorado) {
            // dados do app com problema: cai na lista padrão
        }
        try {
            JSONArray lista = new JSONArray(lerRaw(ctx));
            Calendar c = Calendar.getInstance();
            long local = c.getTimeInMillis() + TimeZone.getDefault().getOffset(c.getTimeInMillis());
            int n = (int) ((local / 86400000L) % lista.length());
            JSONObject x = lista.getJSONObject(n);
            return new Versiculo(x.getString("t"), x.getString("ref"), x.optInt("i", -1));
        } catch (Exception e) {
            return new Versiculo("O SENHOR é meu pastor, nada me faltará.", "Salmos 23:1", 14236);
        }
    }

    private static String lerRaw(Context ctx) throws Exception {
        try (InputStream in = ctx.getResources().openRawResource(R.raw.vdia_padrao)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    // ------------------------------------------------------------------ tela

    static RemoteViews montar(Context ctx, Versiculo v) {
        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget_versiculo);
        rv.setTextViewText(R.id.vdia_texto, v.texto);
        rv.setTextViewText(R.id.vdia_ref, v.ref);
        Intent abrir = new Intent(ctx, MainActivity.class);
        abrir.setAction("vdia.abrir");
        abrir.putExtra(EXTRA_VERSO, v.indice);
        abrir.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 0, abrir,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        rv.setOnClickPendingIntent(R.id.vdia_raiz, pi);
        return rv;
    }

    // ------------------------------------------------------------------ troca de dia

    private static PendingIntent intencaoAtualizar(Context ctx, int[] ids) {
        Intent i = new Intent(ctx, VersiculoWidget.class);
        i.setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE);
        i.putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids);
        return PendingIntent.getBroadcast(ctx, 1, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Alarme simples (não exato, não acorda o celular): basta para trocar o versículo no novo dia. */
    private static void agendarMeiaNoite(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Calendar c = Calendar.getInstance();
        c.add(Calendar.DAY_OF_YEAR, 1);
        c.set(Calendar.HOUR_OF_DAY, 0);
        c.set(Calendar.MINUTE, 1);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        int[] ids = AppWidgetManager.getInstance(ctx).getAppWidgetIds(new ComponentName(ctx, VersiculoWidget.class));
        am.set(AlarmManager.RTC, c.getTimeInMillis(), intencaoAtualizar(ctx, ids));
    }
}
