#!/usr/bin/env python3
"""
Coloca o widget "Versículo do dia" no projeto Android gerado pelo Capacitor.

A pasta android/ é criada do zero a cada compilação (npx cap add android), então este
script roda depois do `npx cap sync android`:

  python3 android-extra/aplicar.py

- copia VersiculoWidget.java, VozPlugin.java e MainActivity.java (com o pacote do appId)
- copia layout, fundo, textos e a configuração do widget
- copia web/vdia.json como lista padrão do widget (res/raw/vdia_padrao.json)
- registra o widget e a consulta ao serviço de voz no AndroidManifest.xml (sem nenhuma permissão nova)
"""
import json
import re
import shutil
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
EXTRA = RAIZ / "android-extra"
MAIN = RAIZ / "android" / "app" / "src" / "main"

CONSULTA_VOZ = """
    <!-- Busca por voz: consulta a janelinha de voz do sistema (android-extra/aplicar.py) -->
    <queries>
        <intent>
            <action android:name="android.speech.action.RECOGNIZE_SPEECH" />
        </intent>
    </queries>
"""

RECEIVER = """
        <!-- Widget "Versículo do dia" (android-extra/aplicar.py) -->
        <receiver
            android:name=".VersiculoWidget"
            android:exported="false"
            android:label="@string/widget_nome">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/widget_versiculo_info" />
        </receiver>
"""


def main():
    if not MAIN.exists():
        sys.exit("✘ android/app/src/main não existe: rode antes  npx cap add android")
    pacote = json.loads((RAIZ / "capacitor.config.json").read_text(encoding="utf-8"))["appId"]
    destino_java = MAIN / "java" / Path(*pacote.split("."))
    destino_java.mkdir(parents=True, exist_ok=True)
    for f in (EXTRA / "java").glob("*.java"):
        (destino_java / f.name).write_text(f.read_text(encoding="utf-8").replace("__PACOTE__", pacote), encoding="utf-8")
        print(f"✔ {f.name} -> {destino_java.relative_to(RAIZ)}")

    for f in (EXTRA / "res").rglob("*"):
        if f.is_file():
            alvo = MAIN / "res" / f.relative_to(EXTRA / "res")
            alvo.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(f, alvo)
    raw = MAIN / "res" / "raw"
    raw.mkdir(parents=True, exist_ok=True)
    lista = json.loads((RAIZ / "web" / "vdia.json").read_text(encoding="utf-8"))
    (raw / "vdia_padrao.json").write_text(json.dumps(lista, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"✔ recursos do widget e lista padrão ({len(lista)} versículos)")

    # Fundo da janela na cor da capa: se o Android reservar uma faixa para a câmera (recorte)
    # ou para as barras do sistema, ela fica vinho como o app, e não branca.
    estilos = MAIN / "res" / "values" / "styles.xml"
    css = estilos.read_text(encoding="utf-8")
    if "biblia_moldura" not in css:
        novo, n = re.subn(r'(<style name="AppTheme\.NoActionBar"[^>]*>)',
                          r'\1\n        <item name="android:windowBackground">@color/biblia_moldura</item>', css, count=1)
        if n != 1:
            sys.exit("✘ styles.xml sem AppTheme.NoActionBar")
        estilos.write_text(novo, encoding="utf-8")
    print("✔ fundo da janela na cor do app (faixas laterais e da câmera)")

    manifesto = MAIN / "AndroidManifest.xml"
    xml = manifesto.read_text(encoding="utf-8")
    if "android.speech.action.RECOGNIZE_SPEECH" not in xml:
        # Android 11+: deixa o app saber se existe o serviço de voz (não é permissão)
        xml = xml.replace("</manifest>", CONSULTA_VOZ + "</manifest>", 1)
        manifesto.write_text(xml, encoding="utf-8")
    if ".VersiculoWidget" not in xml:
        if "</application>" not in xml:
            sys.exit("✘ AndroidManifest.xml sem </application>")
        xml = xml.replace("</application>", RECEIVER + "    </application>", 1)
        manifesto.write_text(xml, encoding="utf-8")
    if not re.search(r'android:launchMode="singleTask"', xml):
        print("! MainActivity não está em singleTask: o toque no widget abre uma nova tela do app")
    print("✔ widget registrado no AndroidManifest.xml")


if __name__ == "__main__":
    main()
