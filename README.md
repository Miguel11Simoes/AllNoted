# AllNoted

App pessoal de notas, tarefas e reuniões, sincronizada entre o PC e o telemóvel.

- **O PC é o "servidor"**: todos os dados e ficheiros ficam em `AllNoted/data/` (copia esta pasta para teres uma cópia de segurança).
- **A mesma app** corre no PC e no telemóvel (instalada como app a partir do browser). No PC a barra de separadores fica à esquerda; no telemóvel, em baixo.
- O telemóvel guarda uma cópia local. Abre e funciona sem ligação, e as alterações sincronizam quando o PC voltar a estar acessível.
- Cada pessoa corre a sua própria cópia no seu PC: os dados nunca saem do teu computador (exceto o texto enviado à IA, se a ativares).

## Requisitos

| O quê | Obrigatório? | Para quê |
|---|---|---|
| **Windows 10/11** | Sim | Os scripts de arranque são `.bat`/PowerShell |
| **[Node.js](https://nodejs.org) 20+** | Sim | Servidor e compilação da app |
| **[FFmpeg](https://ffmpeg.org)** | Sim | Guardar e preparar o áudio das gravações |
| **Chrome ou Edge** | Sim | Abrir/instalar a app |
| **[Ollama](https://ollama.com) + modelo `qwen3:14b`** | Recomendado | Resumos, decisões e tarefas das reuniões, grátis e no teu PC |
| **[Python](https://www.python.org) 3.10+** | Recomendado | Transcrição local rápida (faster-whisper), ver secção 3 |
| **Placa NVIDIA** | Não | Acelera a transcrição e o Ollama (sem ela usa o CPU, mais lento) |
| **Chave da API Anthropic (Claude)** | Não | Alternativa paga ao Ollama para organizar as reuniões |
| **[Tailscale](https://tailscale.com)** | Não | Só para usar a app no telemóvel |
| **Android Studio** | Não | Só para compilar a app Android (APK) |
| **LibreOffice** | Não | Imprimir PowerPoint/Word/Excel nas notas |

### Instalação rápida dos requisitos

Abre o **PowerShell** e corre (o `winget` já vem com o Windows 11):

```powershell
winget install OpenJS.NodeJS.LTS Gyan.FFmpeg Git.Git Python.Python.3.12 Ollama.Ollama
```

Para usar também no telemóvel, instala ainda o Tailscale (ver secção 2):

```powershell
winget install Tailscale.Tailscale
```

Fecha e volta a abrir o PowerShell (para o `PATH` ficar atualizado) e descarrega o modelo de IA (~9 GB; com pouca memória gráfica usa `qwen3:8b`):

```powershell
ollama pull qwen3:14b
```

Confirma que está tudo: `node -v`, `ffmpeg -version`, `python --version`, `ollama list`.

## 1. Instalar e arrancar no PC

1. Descarrega o repositório (`git clone` ou **Code → Download ZIP**) e extrai-o para uma pasta, por exemplo `Documentos\AllNoted`.
2. Duplo clique em **`AllNoted.bat`** (a primeira vez instala e compila). Arranca o servidor (sem janela) e abre a app numa janela própria.
   - Atalho com ícone: `powershell -ExecutionPolicy Bypass -File scripts\create-shortcut.ps1` cria o atalho **AllNoted** no Ambiente de Trabalho e no menu Iniciar. Para afixar: menu Iniciar → AllNoted → botão direito → **Afixar na barra de tarefas**.
   - O logótipo está em `branding/` (vetorial: `logo.svg`; versões quadrada e "maskable" para Android/iPhone; `logo-1024.png`). Os ícones da app estão em `public/` e o ícone do atalho é `AllNoted-xxxx.ico` (gerado por `scripts\create-shortcut.ps1`). O nome "AllNoted" usa a fonte **Space Grotesk** ("All" normal, "Noted" negrito).
3. No Chrome/Edge: menu ⋮ → **Instalar AllNoted** (ou "Instalar página como app"). Fica com ícone próprio e janela própria.
4. (Recomendado) Para o servidor arrancar sozinho quando ligas o PC, corre uma vez:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
   ```

O servidor tem de estar a correr para o telemóvel sincronizar e para enviar as notificações de prazos.

## 2. Ligar o telemóvel (opcional, via Tailscale)

Só precisas disto se quiseres usar a app também no telemóvel. No PC sozinho funciona sem Tailscale.

O telemóvel precisa de **HTTPS** para o microfone, as notificações e a instalação da app. O [Tailscale](https://tailscale.com) dá isso de graça, e funciona em qualquer rede, não só em casa.

1. Instala o Tailscale no PC e entra com a tua conta.
2. No PC (uma vez, num terminal):
   ```powershell
   tailscale serve --bg 4280
   ```
   Isto mostra um endereço do tipo `https://nome-do-pc.xxxx.ts.net`.
   Só os teus dispositivos Tailscale lhe conseguem aceder.
3. No telemóvel: instala a app **Tailscale**, entra com a mesma conta e liga-a.
4. Abre esse endereço `https://…ts.net` no Chrome (Android) ou Safari (iPhone) → **Adicionar ao ecrã principal / Instalar app**.
5. Na app: Settings → Preferences → Notifications → **Ativar neste dispositivo** (faz o mesmo no PC).

### App Android com widget de calendário (opcional)

Em vez de instalar pelo browser, podes compilar a app Android nativa (inclui um widget de calendário para o ecrã principal):

1. Instala o [Android Studio](https://developer.android.com/studio) e abre-o uma vez para descarregar o Android SDK.
2. Com o Tailscale ligado no PC (passo 2 acima), corre:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\build-android.ps1
   ```
   O script deteta o teu endereço `…ts.net` sozinho (ou passa-o com `-Server https://nome-do-pc.xxxx.ts.net`), cria uma chave de assinatura tua (`android/allnoted.keystore`, nunca a publiques) e gera `public/allnoted.apk`.
3. No telemóvel, abre a app pelo browser → Settings → Preferences → **App Android**, descarrega o APK e instala-o (aceita "instalar de fontes desconhecidas").

> ⚠️ **Segurança:** o servidor não tem login. Não o exponhas diretamente à internet (port forwarding, `HOST=0.0.0.0` numa rede pública…). Usa só o Tailscale, que limita o acesso aos teus dispositivos.

## 3. IA das reuniões

- **Transcrição**: por defeito é feita **localmente no PC** com o Whisper (grátis, privado). A primeira vez descarrega o modelo (~250 MB). Em Settings → Preferences → AI podes escolher o modelo (base / small / large) ou usar a API da OpenAI (mais rápida, precisa de chave).
- **Transcrição rápida (opcional)**: com Python instalado, corre uma vez
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\setup-whisper.ps1          # com placa NVIDIA
  powershell -ExecutionPolicy Bypass -File scripts\setup-whisper.ps1 -NoGpu   # sem placa NVIDIA
  ```
  Isto cria `tools\whisper` com o faster-whisper (modelo large-v3-turbo, ~1,6 GB descarregado na primeira utilização). Reinicia o AllNoted e passa a ser usado automaticamente. Sem este passo, a app usa o Whisper incluído (mais lento).
- **Organização das notas** (resumo, decisões, tarefas): escolhe-se em **Settings → Preferences → AI → IA para as notas das reuniões**.
  - **Ollama (por defeito)**: grátis e privado, corre no teu PC. Precisa do Ollama aberto e do modelo descarregado (`ollama pull qwen3:14b`). Podes mudar o modelo no campo **Modelo do Ollama**.
  - **Claude** (`claude-opus-5-5`, pago à Anthropic): cola a tua chave da API (obtida em [console.anthropic.com](https://console.anthropic.com)) no mesmo ecrã e escolhe **Claude**. Em alternativa, define a variável de ambiente `ANTHROPIC_API_KEY`.
  - Sem nenhum dos dois, a app funciona na mesma, só não gera resumos.
- O idioma da gravação (Português ou Inglês) escolhe-se **em cada reunião, antes de começar a gravar**. O valor inicial para reuniões novas define-se em Settings → Preferences → AI. (O Whisper local não deteta o idioma sozinho.)
- Aparência: em Settings → Preferences → Appearance escolhes o tema (Graphite, Midnight, Black, Light, Paper), a cor de destaque e o idioma da interface.

## 4. Imprimir ficheiros nas notas

Arrasta ficheiros para cima de uma nota (ou usa o botão de clipe), e escolhe **Imprimir na nota** ou **Anexar**:

| Ficheiro | Impressão |
|---|---|
| PDF | Páginas no canvas. Ficam nítidas a qualquer zoom porque são redesenhadas à resolução do zoom |
| Imagens | Imagem no canvas |
| Markdown | Como documento, ou **em overview** (cada secção vira um cartão, lado a lado) |
| Código (Verilog, VHDL, C, Python, Tcl/XDC, …) | Com cores de sintaxe e números de linha. Clica num número de linha para a marcar a cor |
| PowerPoint / Word / Excel | Precisa do **LibreOffice** instalado no PC (converte para PDF). Sem ele, o ficheiro fica anexado |
| Outros | Anexados, com botão para abrir |

Por cima de tudo podes escrever com a caneta (traço livre), sublinhar com o marcador (só linhas retas), apagar e criar caixas de texto. As cores e espessuras aparecem numa barra por baixo da barra de ferramentas.
Atalhos no PC: `V` selecionar, `P` caneta, `H` marcador, `E` borracha, `T` texto, `Ctrl+Z` desfazer, `Del` apagar, `0` ajustar, roda do rato = zoom, `Espaço`+arrastar = mover.
Com uma caneta (tablet/S-Pen), o dedo move a vista e a caneta desenha.

## Limitações conhecidas

- **Gravar uma chamada Zoom/Meet só funciona no PC.** Os browsers de telemóvel não deixam uma app web capturar o áudio de outras apps. No telemóvel usa "Gravar áudio" com a chamada em alta-voz.
- **Gravar com o ecrã bloqueado**: funciona no Android com a app instalada (aparece a notificação "a usar o microfone"). No iPhone o Safari pode parar a gravação ao bloquear. Ativa "Manter ecrã ligado" se precisares. O áudio é enviado aos bocados de 4 s e guardado no telemóvel até chegar ao PC, por isso uma falha de rede não faz perder a gravação.
- As notificações são enviadas pelo PC, por isso só chegam se o servidor estiver a correr.

## Desenvolvimento

```bash
npm install
npm run dev      # servidor + Vite com hot reload em http://localhost:4280
npm run build    # gera dist/
npm start        # servidor de produção
```

Variáveis opcionais: `PORT` (4280), `HOST` (127.0.0.1; usa `0.0.0.0` para expor na rede local), `ALLNOTED_DATA` (pasta de dados), `FFMPEG_PATH`, `SOFFICE_PATH`.

## Apoiar o projeto

O AllNoted é grátis e open source. Se te for útil, podes apoiar o desenvolvimento em [GitHub Sponsors](https://github.com/sponsors/Miguel11Simoes) ❤️

## Licença

[MIT](LICENSE)
