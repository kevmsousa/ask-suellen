# Ask Suellen

## A chave do Gemini

Quem usa o app não digita chave nenhuma. Ela fica só no servidor (Worker):

- **No seu computador:** cole em `worker/.dev.vars`, na linha `GEMINI_API_KEY=...` (o Git ignora esse arquivo).
- **Publicado:** `npx wrangler secret put GEMINI_API_KEY`.

Não coloque a chave no código do `frontend`: qualquer visitante conseguiria copiá-la.

## Rodar no seu computador (Node.js 22+)

Terminal 1:

    cd worker
    npm install
    npm run dev

Terminal 2:

    cd frontend
    npm install
    npm run dev

Abra http://localhost:5173 no Chrome ou Edge. Use fones de ouvido.

## Como chamar a Suellen

- **Dizer o nome dela:** ela responde.
- **Clicar em "Chamar Suellen":** ela responde a próxima frase de qualquer pessoa da sala.
- **Segurar o botão, falar e soltar:** ela responde ao que você disse.

Português e inglês são reconhecidos automaticamente.

A voz é definida em `TTS_VOICE`, no `worker/wrangler.toml`.

## Publicar

1. Em `worker/wrangler.toml`, troque `SEU-USUARIO` em `ALLOWED_ORIGINS`.
2. Em `worker`: `npx wrangler login`, `npm run deploy`, `npx wrangler secret put GEMINI_API_KEY`.
3. Envie o projeto para um repositório no GitHub (branch `main`).
4. No GitHub: Settings > Pages > Source: **GitHub Actions**.
5. Settings > Secrets and variables > Actions > Variables: crie `WORKER_URL` com a URL do Worker e rode o workflow.

## Limites conhecidos

- O áudio de cada fala é enviado ao Google (Gemini) para virar legenda. A legenda aparece quando a pessoa termina a frase.
- Cada fala consome uma requisição, e cada resposta da Suellen mais uma (a voz). Se o limite da voz acabar, entra a voz do navegador.
- Só há STUN: em algumas redes (dados móveis, empresas) o vídeo pode não conectar. Resolver exige um servidor TURN.
- A verificação de origem não impede abuso por scripts: a chave do servidor pode ter a cota consumida.
- No plano gratuito do Gemini, o Google pode usar os textos e o áudio para melhorar os produtos dele.
