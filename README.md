# Ritmo — Tarefas diárias

Site de tarefas diárias com visual pastel e profissional. Permite criar, editar, concluir, excluir (com opção de desfazer), marcar tarefas como urgentes — alterando a cor do cartão — e priorizá-las manualmente com as setas para cima/baixo. Os dados podem ser armazenados em um JSON local ou em um arquivo JSON do Google Drive.

Por padrão, os dados ficam em um banco de dados simples em JSON: **`data/tasks.json`**. Para usar o arquivo do Google Drive, siga a configuração abaixo.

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
  ]
}
```

- A ordem das tarefas no site é exatamente a ordem do array `tasks`.
- No modo local, as escritas são atômicas (arquivo temporário + renomeação) para evitar dados corrompidos.
- Para fazer backup local, basta copiar `data/tasks.json`; no modo Google Drive, use o histórico de versões ou baixe uma cópia do arquivo.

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

Para implantação, cadastre `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` como **GitHub Actions Secret** (nunca como variável comum), e `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `DATA_PROVIDER` e `GOOGLE_DRIVE_FILE_ID` como Actions Variables. O workflow precisa passá-los ao processo Node. Se o app roda num provedor de hospedagem, configure esses valores também no ambiente desse provedor: Secrets/Variables do GitHub Actions não são transferidos automaticamente para o processo de produção.

O ID do link informado já é o padrão; `GOOGLE_DRIVE_FILE_ID` pode ser omitido para esse arquivo. O arquivo precisa ser um JSON comum com a estrutura `{"version":1,"tasks":[...]}`. Se a conta de serviço não conseguir ler o arquivo ou a autenticação falhar, o servidor não inicia e não troca silenciosamente para o banco local. Para voltar ao arquivo local, use `DATA_PROVIDER=local` ou remova essa variável.

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `DATA_PROVIDER` | `local` | Provedor de armazenamento: `local` ou `google-drive` |
| `GOOGLE_DRIVE_FILE_ID` | ID do arquivo configurado acima | ID do arquivo JSON no Drive |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | — | E-mail `client_email` da conta de serviço |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | — | Chave `private_key`; use Secret no deploy |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | — | Alternativa: conteúdo completo da chave JSON; use Secret |
| `GOOGLE_SERVICE_ACCOUNT_FILE` | — | Caminho para a chave JSON da conta de serviço; alternativa para uso local |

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

## API

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/api/tasks` | Lista as tarefas na ordem salva |
| `POST` | `/api/tasks` | Cria uma tarefa no topo `{ title, notes?, urgent? }` |
| `PATCH` | `/api/tasks/:id` | Atualiza `title`, `notes`, `urgent`, `done` e/ou `date` |
| `DELETE` | `/api/tasks/:id` | Exclui uma tarefa e devolve `{ task, index, tasks }` |
| `PUT` | `/api/tasks/reorder` | Salva a ordem completa `{ ids: [...] }` |
| `POST` | `/api/tasks/restore` | Restaura uma tarefa excluída `{ task, index }` |

Erros retornam JSON no formato `{ "error": "mensagem" }`.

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
└── data/tasks.json    # Banco de dados JSON
```
