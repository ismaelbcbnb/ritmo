# Ritmo — Tarefas e entregas

Aplicação web para organizar tarefas diárias e acompanhar as entregas da fábrica de software em uma única interface. Tarefas e entregas compartilham um arquivo JSON local ou um arquivo JSON no Google Drive.

No modo local, os dados ficam em `data/tasks.json`. No modo Google Drive, o app usa o arquivo configurado em `GOOGLE_DRIVE_FILE_ID`. A estrutura combinada preserva `tasks` e guarda os registros de Entregas em `deliveries`.

## Como rodar

Requer Node.js 18 ou superior. Não há dependências externas para instalar.

```bash
npm start
```

Depois abra **http://localhost:3000** no navegador.

Para desenvolvimento com recarga automática do servidor:

```bash
npm run dev
```

## Banco de dados JSON

O arquivo [`data/tasks.json`](data/tasks.json) é criado automaticamente na primeira execução, com tarefas de exemplo, e atualizado a cada alteração feita pelo site (criar, editar, concluir, marcar urgência, reordenar, excluir e restaurar).

Formato:

```json
{
  "version": 1,
  "updatedAt": "2026-12-22T12:00:00.000Z",
  "tasks": [
    {
      "id": "uuid-da-tarefa",
      "title": "Enviar proposta revisada para o cliente",
      "notes": "Conferir escopo, prazos e valores antes de enviar.",
      "urgent": true,
      "done": false,
      "createdAt": "2026-12-22T11:55:00.000Z",
      "updatedAt": "2026-12-22T11:55:00.000Z"
    }
  ],
  "deliveries": [
    {
      "idContagem": 181,
      "numCard": 138667,
      "numContagem": 1538998,
      "pontosDeFuncao": 0.7,
      "sistema": "S635",
      "validado": true,
      "entregue": true,
      "link": "https://s2clmg01/ccm/web/projects/%5BPA%5D%20Gest%C3%A3o%20de%20Contratos#action=com.ibm.team.workitem.viewWorkItem&id=1538998",
      "mes": "Dezembro/2026"
    }
  ]
}
```

- A ordem das tarefas no site é exatamente a ordem do array `tasks`.
- Entregas são mantidas separadamente no array `deliveries`; operações em uma coleção preservam a outra.
- No modo local, as escritas são atômicas (arquivo temporário + renomeação) para evitar dados corrompidos.
- Para fazer backup local, copie o arquivo JSON; no modo Google Drive, use o histórico de versões ou baixe uma cópia do arquivo.

### Usar um arquivo do Google Drive

O acesso ao Drive é feito somente pelo servidor, com uma conta de serviço. A chave privada não é enviada ao navegador.

1. No Google Cloud Console, crie/selecione um projeto e habilite a **Google Drive API**.
2. Crie uma conta de serviço e gere uma chave JSON. Guarde o arquivo fora desta pasta do projeto; não envie a chave por chat nem a publique.
3. Abra o JSON da chave e copie o valor de `client_email`.
4. Compartilhe o arquivo JSON do Drive com esse e-mail, dando permissão de **Editor**. O link público de leitura, sozinho, não permite gravar.
5. Para uso local, preencha `GOOGLE_SERVICE_ACCOUNT_EMAIL` com o `client_email` e `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` com o `private_key` do JSON no arquivo `.env`. Na chave privada, mantenha as quebras de linha como `\n` literais em uma única linha. Como alternativa, configure `GOOGLE_SERVICE_ACCOUNT_FILE` com o caminho externo do arquivo JSON. O `.env` já está ignorado pelo Git. Inicie o app:

```bash
npm start
```

Para implantação, configure a conta de serviço no ambiente do servidor que executa o Node. As variáveis e Secrets do GitHub Actions não são transferidos para o processo de produção.

O ID do link informado já é o padrão; `GOOGLE_DRIVE_FILE_ID` pode ser omitido para esse arquivo. O arquivo precisa ser um JSON comum com a estrutura `{"version":1,"tasks":[...]}`. Se a conta de serviço não conseguir ler o arquivo ou a autenticação falhar, o servidor não inicia e não troca silenciosamente para o banco local. Para voltar ao arquivo local, use `DATA_PROVIDER=local` ou remova essa variável.

### Migrar os dados de Entregas para o JSON do Ritmo

1. Configure no `.env` local a mesma conta de serviço e o mesmo `GOOGLE_DRIVE_FILE_ID` usados pelo Ritmo.
2. Execute `npm run merge:deliveries`. O script **lê** o JSON atual do Drive, preserva a coleção de tarefas, junta os registros do antigo `entregas/dados.json` em `deliveries` e cria `data/ritmo-merged.json` localmente. Ele não grava no Drive.
3. Revise e envie `data/ritmo-merged.json` como uma nova versão do arquivo JSON existente no Drive, preservando o mesmo ID. Não crie outro arquivo com um ID diferente, pois o backend usa o ID já configurado.
4. Mantenha esse arquivo local privado: ele contém tarefas e links internos, e está excluído do Git. O projeto não envia essa cópia automaticamente.

O merge para com erro se detectar IDs ou números de entrega duplicados, para evitar substituir silenciosamente registros.

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `DATA_PROVIDER` | `local` | Provedor de armazenamento: `local` ou `google-drive` |
| `GOOGLE_DRIVE_FILE_ID` | ID do arquivo configurado acima | ID do arquivo JSON no Drive |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | — | E-mail `client_email` da conta de serviço |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | — | Chave `private_key`; use Secret no deploy |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | — | Alternativa: conteúdo completo da chave JSON; use Secret |
| `GOOGLE_SERVICE_ACCOUNT_FILE` | — | Caminho para a chave JSON da conta de serviço; alternativa para uso local |

## Publicar no GitHub Pages com API no Render

O GitHub Pages publica somente o frontend estático. A API e o acesso privado ao Drive rodam no Render; a chave privada nunca deve ser colocada no repositório, no Pages ou em uma variável pública do GitHub.

1. **Revogue a chave de serviço anterior e gere outra.** Uma chave privada foi encontrada no antigo modelo `.env.example`; não a reutilize. No Google Cloud Console, desative/exclua essa chave e crie uma nova.
2. No Render, crie um Blueprint apontando para este repositório e use o [`render.yaml`](render.yaml). Ele cria o serviço `ritmo-api` com API, armazenamento no Drive e acesso HTTPS.
3. Quando o Render pedir os valores secretos, informe `GOOGLE_SERVICE_ACCOUNT_EMAIL`, a nova `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` e `APP_PASSWORD`. Use uma senha aleatória forte com pelo menos 16 caracteres. O login é exigido em produção; sessões permanecem ativas até o usuário sair, inclusive após reiniciar o servidor.
4. Compartilhe o arquivo `tasks.json` do Drive com o e-mail da conta de serviço, com permissão **Editor**. Sem isso, o serviço poderá falhar ao iniciar ou não conseguirá gravar.
5. No GitHub, abra **Settings → Pages** e escolha **GitHub Actions** como fonte de publicação.
6. Em **Settings → Secrets and variables → Actions → Variables**, crie a variável `API_BASE_URL` com a origem HTTPS mostrada pelo Render, por exemplo `https://ritmo-api.onrender.com` (sem `/api` e sem caminho adicional). A URL é pública; não coloque senhas ou chaves nela.
7. Envie as alterações para a branch `main`. O workflow `.github/workflows/pages.yml` publica o frontend e configura a URL da API automaticamente. A URL do site será `https://ismaelbcbnb.github.io/ritmo/`.

O backend permite chamadas do navegador somente a partir da origem GitHub Pages configurada em `CORS_ORIGINS`, e exige login por senha para ler ou alterar tarefas. CORS não substitui autenticação. Se o usuário ou nome do repositório mudar, ajuste `CORS_ORIGINS` no `render.yaml`. O plano gratuito do Render pode suspender o serviço quando fica sem uso; a primeira abertura depois disso pode demorar.

## Funcionalidades

- **CRUD completo:** criar, listar, editar, concluir/reabrir e excluir tarefas (com confirmação e botão **Desfazer**).
- **Urgente:** a bandeirinha no cartão ou o interruptor no formulário marca a tarefa como urgente; o cartão muda para tons de rosa e ganha um selo “Urgente”.
- **Datas rápidas:** os botões no cartão movem a tarefa para hoje ou para o próximo dia útil. O próximo dia útil considera fins de semana e feriados nacionais fixos, além da Sexta-feira Santa; feriados estaduais e municipais não são considerados.
- **Prioridade manual:** as setas ↑ e ↓ movem a tarefa na lista; a nova ordem é salva no JSON. A ordenação funciona também dentro dos filtros.
- **Filtros:** todas, para fazer, urgentes (pendentes) e concluídas, com contadores em tempo real.
- **Progresso do dia:** anel de progresso e resumo de pendentes, concluídas e urgentes.
- **Atalho de teclado:** pressione `N` (fora de campos de texto) para abrir o formulário de nova tarefa.
- **Modo escuro:** botão **Modo escuro / Modo claro** no cabeçalho alterna o tema; a preferência fica salva no navegador e, sem escolha salva, o site segue o tema do sistema operacional.
- **Acessibilidade:** navegação por teclado, foco visível, rótulos ARIA, anúncios para leitores de tela e respeito a `prefers-reduced-motion`.
- **Responsivo:** layout adaptado para desktop, tablet e celular.
- **Entregas:** filtros por mês, sistema, entrega e validação; busca; tabela ordenável; status; edição, exclusão e troca de mês; exportação para PDF com links clicáveis.
- **Meses de referência:** gerados automaticamente em ordem cronológica do ano mais antigo de entrega até o próximo mês, sem CRUD ou lista de meses no JSON.

## API

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/api/tasks` | Lista as tarefas na ordem salva |
| `POST` | `/api/tasks` | Cria uma tarefa no topo `{ title, notes?, urgent? }` |
| `PATCH` | `/api/tasks/:id` | Atualiza `title`, `notes`, `urgent`, `done` e/ou `date` |
| `DELETE` | `/api/tasks/:id` | Exclui uma tarefa e devolve `{ task, index, tasks }` |
| `PUT` | `/api/tasks/reorder` | Salva a ordem completa `{ ids: [...] }` |
| `POST` | `/api/tasks/restore` | Restaura uma tarefa excluída `{ task, index }` |
| `GET` | `/api/deliveries` | Lista as entregas |
| `POST` | `/api/deliveries` | Cria entrega; sistema fixo `S635` e link automático |
| `PATCH` | `/api/deliveries/:id` | Atualiza os campos da entrega |
| `DELETE` | `/api/deliveries/:id` | Exclui uma entrega |

Erros retornam JSON no formato `{ "error": "mensagem" }`.

Em produção, `POST /api/login` recebe `{ "password": "..." }` e retorna um token de sessão. Envie-o nas demais chamadas protegidas como `Authorization: Bearer <token>`. `POST /api/logout` encerra a sessão; `GET /api/health` é público para a verificação de disponibilidade do Render.

O navegador mantém o token de sessão até o logout, sem salvar a senha. A API persiste apenas o hash do token junto aos dados para restaurar as sessões após reinicializações.

## Configuração opcional

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `PORT` | `3000` | Porta do servidor |
| `HOST` | `127.0.0.1` | Endereço de escuta (use `0.0.0.0` para acessar de outros dispositivos) |
| `DATA_FILE` | `./data/tasks.json` | Caminho alternativo do arquivo de banco de dados |
| `DATA_PROVIDER` | `local` | Provedor: `local` ou `google-drive` |
| `GOOGLE_DRIVE_FILE_ID` | ID do arquivo configurado acima | Arquivo JSON no Drive (modo `google-drive`) |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | — | E-mail da conta de serviço (modo `google-drive`) |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | — | Chave privada da conta de serviço; mantenha como Secret |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | — | Alternativa: JSON completo da chave |
| `GOOGLE_SERVICE_ACCOUNT_FILE` | — | Caminho local para a chave JSON (alternativa ao conteúdo em variável) |
| `APP_PASSWORD` | — | Senha de acesso da API; obrigatória em produção e armazenada como Secret no Render |
| `CORS_ORIGINS` | — | Origens web autorizadas a chamar a API, separadas por vírgula |
| `API_BASE_URL` | — | Origem HTTPS da API; usada pelo workflow do Pages como variável do GitHub Actions |

Exemplo: `PORT=4000 npm start`.

## Estrutura

```text
.
├── server.js          # Servidor HTTP + API + persistência local ou Google Drive
├── index.html         # Estrutura da página
├── styles.css         # Estilos, paleta pastel, modo escuro e responsividade
├── theme.js           # Aplica o tema salvo/sistema antes da primeira pintura
├── app.js             # Interações, filtros, modais, priorização e integração com a API
├── favicon.svg
├── assets/fonts/      # DM Sans e Instrument Serif (arquivos locais)
├── data/tasks.json    # Banco de dados local de desenvolvimento
└── data/ritmo-merged.json # Snapshot combinado local, privado e não versionado
```

Os testes da API e das regras de persistência rodam com `npm test`.
