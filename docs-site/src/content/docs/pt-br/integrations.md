---
source:
  start:
    "b2648c99873a2b68"
  "#where-integrations-live":
    "fc6ae2648e8add27"
  "#github-gitlab-github-enterprise-and-bitbucket":
    "b4f6d70e7cabdb46"
  "#google-gmail-calendar-drive-docs-and-sheets":
    "2a981e7aeb5ac728"
  "#banks":
    "cf0703054743e7e2"
  "#clickup":
    "e026ca51ea6a9449"
  "#mcp-servers":
    "c0484ebbf4f55513"
  "#on-a-computer-your-organization-manages":
    "ce24689b954296dc"
  "#a-server-that-asks-you-to-sign-in":
    "1a7eba7bde140bc3"
  "#slack":
    "ac4e0d07820e5b76"
  "#outlook":
    "904ee658cd2f3de6"
  "#mollie":
    "81e45ddbe7d76e90"
  "#rentman":
    "e27ca381b49d2e1f"
  "#a-server-that-needs-an-app-of-your-own":
    "6c3a81ca5eb21447"
  "#what-each-action-may-do-without-asking-you":
    "4c6c931416512931"
  "#a-crewmate-that-reads-words-anyone-can-write":
    "0e9db82c221cf93e"
  "#what-an-integration-can-tell":
    "f9bc5aa28ccae671"
  "#the-infinitary-command":
    "00ddff5c32438108"
  "#private-sites":
    "2b9ff9c62d57a5ba"
  "#next":
    "505f7c24335e55d4"
  "#1password":
    "f8b40f091bfc5b65"
  "#e-boekhouden":
    "3c04d89a9258d568"
title: Integrações
description: Conecte GitHub, GitLab, Bitbucket, Google e servidores MCP para que seu imediato e sua tripulação possam alcançá-los, e escolha o que cada um pode fazer sem perguntar a você.
---

Uma integração é uma conexão com algo fora dos seus projetos, como o GitHub, o Gmail ou um serviço seu.
Cada uma tem o login feito em seu nome.
Seu imediato, sua tripulação, suas automações e seus painéis a alcançam do mesmo jeito, pelo mesmo login e com as mesmas regras.

<img class="picture-dark" src="/pictures/integrations-dark.webp" alt="Ajustes, seção Integrações: Onde seus projetos ficam, com o grupo deste computador, que tem um login do GitHub, sua linha Commits como e botões para adicionar GitHub Enterprise, GitLab ou Bitbucket, depois o grupo de outro computador com o próprio login do GitHub, depois Conexões com um servidor Notes que roda neste computador e botões para adicionar Google, um servidor MCP, Notion, Linear, Atlassian ou Slack." width="1100" height="693" />
<img class="picture-light" src="/pictures/integrations-light.webp" alt="Ajustes, seção Integrações: Onde seus projetos ficam, com o grupo deste computador, que tem um login do GitHub, sua linha Commits como e botões para adicionar GitHub Enterprise, GitLab ou Bitbucket, depois o grupo de outro computador com o próprio login do GitHub, depois Conexões com um servidor Notes que roda neste computador e botões para adicionar Google, um servidor MCP, Notion, Linear, Atlassian ou Slack." width="1100" height="693" />

## Onde ficam as integrações {#where-integrations-live}

Abra **Ajustes** e depois **Integrações**.
Você também pode buscar **Abrir Integrações** na busca de comandos.

A aba tem duas listas.
**Onde seus projetos ficam** tem um grupo para cada um dos seus computadores, começando pelo computador do seu imediato.
Cada grupo mostra os logins desse computador no GitHub, GitLab, GitHub Enterprise ou Bitbucket e, abaixo de cada login, **Commits como**: o nome e o e-mail que os novos commits de tarefas levam ali.
**Conexões** tem todo o resto que seu imediato e sua tripulação alcançam, de qualquer computador.

Cada linha é uma conexão.
Ela mostra o nome da conexão, com qual login ela está ou onde ela roda, e quantas das suas ações estão ativadas.
Abra uma linha para ver as ações dela e o que ela pode avisar às suas automações.

O menu no fim de uma linha tem:

- **Pausada**: enquanto o interruptor estiver ligado, ninguém a alcança.
- **Renomear**, disponível para uma conexão bancária.
- **Verificar agora**, que verifica se a conexão ainda funciona.
- **Editar comando**, disponível para um servidor MCP local.
- **Sair e remover**, ou **Remover** para um servidor MCP.

Os botões abaixo de cada grupo e abaixo de **Conexões** conectam algo novo, como **GitHub**, **Google** ou **Servidor MCP**.
Você também pode pedir ao seu imediato que conecte algo.
Fazer login é sempre com você, então seu imediato traz um cartão que abre esta aba.

## GitHub, GitLab, GitHub Enterprise e Bitbucket {#github-gitlab-github-enterprise-and-bitbucket}

Seu login no lugar onde seus projetos ficam é guardado aqui.
Veja em [Projetos](/pt-br/projects/#your-github-gitlab-or-bitbucket-sign-in) como o Infinitary o usa para clonar um projeto e oferecer as alterações dele.

- **GitHub**: você digita um código na página do GitHub no seu navegador.
  Se o GitHub CLI estiver neste computador e a sua organização bloquear apps como o Infinitary, **Usar o GitHub CLI** usa o login que o GitHub CLI já tem.
- **GitLab**: você faz login no navegador ou cola uma chave, no gitlab.com ou no seu próprio servidor GitLab.
- **GitHub Enterprise**: você cria uma chave no seu próprio servidor e a cola aqui.
- **Bitbucket**: você cria um token de API na sua conta da Atlassian e o cola aqui, para o bitbucket.org.
  Para o seu próprio servidor Bitbucket Data Center, versão 8.19 ou mais recente, você informa o endereço dele e cola um token de acesso HTTP que cria nele, com as permissões Project read e Repository write.
  Uma linha do Data Center oferece as ações que o servidor tem, nos caminhos do próprio servidor, portanto nenhuma para issues, pipelines ou downloads, e **Permitir nesta tarefa** vale para uma ação em um repositório.

Cada linha oferece ações com nome, como **Ler um arquivo**, **Criar uma issue** e **Abrir uma solicitação de pull**, em grupos como **Issues** e **Solicitações de pull**.
São elas que seu imediato e sua tripulação usam para consultar coisas ou agir ali além do trabalho da própria tarefa.
As exclusões começam desativadas, então você ativa as de que um trabalho precisa.
Uma lista de variáveis ou segredos mostra os nomes, nunca os valores, e nenhuma ação aqui mescla nem muda o branch padrão.
O branch de uma tarefa, a solicitação de pull dela, as verificações e a mesclagem seguem os ajustes do seu projeto.

Se outro computador roda trabalho para você, ele tem seu próprio grupo aqui, com o próprio login do GitHub para clonar e fazer push ali.
Veja [Seus outros computadores](/pt-br/your-other-computers/).

Sair do GitHub interrompe clones privados e solicitações de pull até você fazer login de novo.

## Google: Gmail, Agenda, Drive, Documentos e Planilhas {#google-gmail-calendar-drive-docs-and-sheets}

O Google é um único login para o Gmail, a Agenda, o Drive, o Documentos e o Planilhas.
O Infinitary os alcança pelos próprios servidores do Gmail, da Agenda, do Drive, do Documentos e do Planilhas do Google para agentes de IA, com uma conexão com o Google que é sua: um cliente que você cria no seu próprio projeto do Google Cloud, no modo pessoal do Google.
O Google não o revisa, não mostra nenhum alerta e não encerra o login dele depois de 7 dias.

1. Aperte **Google**, que abre **Configure sua própria conexão com o Google**.
2. Aperte **Abrir a página do Google** e faça login lá com a conta do Google que você vai conectar.
   O Google preenche a página.
   Faça três coisas lá:

   - Digite qualquer nome, como Infinitary.
   - Marque “I agree to the Google API Services: User Data Policy.”
   - Toque em Continue e depois em Download JSON.

   Deixe todo o resto como está.
3. O Infinitary mantém o token oculto em Secrets, lista os cofres acessíveis, recomenda um token somente leitura e avisa se ele alcançar mais de um cofre.
4. Aperte **Guardar e fazer login**.
5. Leia **Antes de conectar o Google**: o que o Infinitary usa da sua conta, para onde vai e por quanto tempo fica.
6. Aperte **Aceitar e continuar para o Google**, ou **Cancelar** para não pedir nada ao Google.
7. Termine o login na página do Google no seu navegador, com a conta do Google que criou seu cliente, e permita todas as permissões que ela listar.
   A permissão do Drive cobre todo o seu Drive, incluindo as pastas.

O Infinitary guarda a chave secreta do cliente em [Segredos](/pt-br/secrets/) neste computador, e seu imediato e sua tripulação nunca a veem.
Seu cliente só atende a conta do Google que o criou.
Você o configura uma única vez: depois disso, fazer login no Google começa pelo aviso.
Se você deixar desmarcada uma permissão do Gmail ou da Agenda, o Infinitary não guarda nada e você pode fazer login de novo.
Se você deixar só o Drive desmarcado, o Gmail e a Agenda se conectam mesmo assim, e a linha do Google diz **Drive, Documentos e Planilhas não adicionados**.
Aperte **Fazer login de novo** na linha e aperte Select all na página do Google para adicioná-lo.
Toda vez que você faz login no Google, o aviso aparece primeiro.

A linha do Google diz quando a conexão precisa de você:

- **Fazer login de novo**: uma conexão feita antes pelo cliente que o Infinitary compartilhava com todos não funciona mais, porque esse cliente deixou de existir.
  Aperte **Fazer login de novo**, que abre **Configure sua própria conexão com o Google**, para criar seu próprio cliente e conectar de novo.
- **Para em**, com uma data: seu cliente não está no modo pessoal, então o Google encerra o login dele nessa data.
  Aperte **Configurar de novo** e crie um cliente no modo pessoal.
- **Seu cliente do Google parou**: o Google não aceita mais seu cliente, talvez porque ele foi excluído no Google Cloud.
  Aperte **Configurar de novo**.
- **Marque seu cliente para agentes**: os servidores do Google para agentes de IA só aceitam um cliente marcado para um agente com IA, e o seu não está.
  Aperte **Abrir o Google Cloud**, marque “Use this client for an AI-powered agent” no seu cliente e salve.
  O Infinitary verifica de novo quando você voltar.
- **Ativar Agenda**, ou **Ativar os serviços do Google** quando quatro ou mais estão desativados: esses serviços estão desativados no seu projeto do Google Cloud.
  Aperte **Ativar no Google Cloud** e depois Next e Enable na página do Google.
  O Infinitary verifica de novo quando você voltar, e continua verificando por alguns minutos, porque o Google pode levar esse tempo para ativar um serviço.

Nesses dois últimos casos, você continua com o login feito, e nada precisa ser configurado de novo.

No seu iPhone ou iPad, a configuração pela linha do Google é feita do mesmo jeito: você escolhe o arquivo de cliente ou cola o conteúdo dele.

Com o Google conectado, seu imediato e sua tripulação podem buscar nos seus e-mails, ler uma mensagem ou uma conversa inteira, salvar um anexo na pasta de uma tarefa, aplicar marcadores ou estrelas a mensagens, arquivá-las ou marcá-las, escrever e alterar rascunhos e enviar uma mensagem.
A partir de 1º de fevereiro de 2027, o Google não deixa nenhum agente de IA buscar um arquivo anexado a uma mensagem; a partir daí, você mesmo o salva pelo Gmail.
Na Agenda, eles podem listar e buscar seus eventos, ler um evento, encontrar horários em que todos estão livres, criar ou atualizar um evento, convidar alguém e responder a um convite.
No Drive, eles podem encontrar seus arquivos, ler um arquivo como texto e salvar um arquivo na pasta de uma tarefa, com um documento, uma planilha ou uma apresentação do Google exportados como PDF ou como arquivo do Office.
Também podem ver quem pode abrir um arquivo, seus comentários e suas versões, criar, copiar, renomear e mover arquivos e pastas, enviar uma nova versão, compartilhar um arquivo, responder a um comentário e pedir acesso.
No Documentos, eles podem ler um documento com seus títulos, listas e tabelas, criar um a partir de um texto com títulos, listas, negrito e links, adicionar texto no fim e substituir palavras nele.
No Planilhas, eles podem ler as abas ou as células de uma planilha, criar uma planilha com suas abas e primeiras linhas, definir células e fórmulas, adicionar linhas depois da última preenchida, adicionar, renomear e copiar abas e inserir linhas ou colunas.
Mover e-mails ou um arquivo para a lixeira, excluir um evento e limpar células começam em **Desativada**, e você ativa cada uma por conta própria.
Depois de ativada, a ação funciona em **Google pergunta**, então com seus próprios e-mails, arquivos, eventos ou células ela segue sem pergunta; coloque-a em **Pergunta a você** para ser perguntado a cada vez.

O próprio Google pergunta a você antes que seu imediato ou sua tripulação leiam ou alterem o que outras pessoas possuem ou veem, como um e-mail de um remetente externo, um documento compartilhado ou um evento com convidados.
Por isso as leituras e alterações do Google começam em **Google pergunta**: o Infinitary não pergunta, e a pergunta do Google é a única.
Marcadores, rascunhos e alterações nos seus próprios eventos, documentos e planilhas então seguem sem pergunta.
Enviar uma mensagem, convidar alguém, responder a um convite, compartilhar um arquivo, responder a um comentário e pedir acesso começam em **Pergunta a você**, então o Infinitary pergunta antes de cada uma.
Criar ou atualizar um evento com convidados é uma alteração, então ali só o Google pergunta.
Coloque qualquer ação em **Pergunta a você** para o Infinitary perguntar antes também; aí **Permitir nesta tarefa** vale para um documento ou uma planilha.

Quando o Google pergunta, o Infinitary mostra a pergunta em um cartão que diz que é o Gmail, a Agenda, o Drive, o Documentos ou o Planilhas que pergunta, com o motivo que seu imediato ou tripulante deu, e com cada opção do Google como um botão próprio, nas palavras do Google.
Nada é executado até você apertar um deles, e sua escolha responde só a essa chamada.
Uma escolha de sempre permitir fica guardada pelo Google, não pelo Infinitary: depois dela, nada pergunta antes de uma ação em **Google pergunta**.

O que seu imediato e sua tripulação leem fica nas conversas salvas deles por 30 dias.
Depois, uma nota toma o lugar disso.
Para excluir antes, aperte **Excluir** na linha **Excluir conteúdo do Google**, em **Dados**, no fim da aba.
Um anexo ou arquivo salvo fica na pasta da tarefa até a tarefa ser encerrada ou até passarem 30 dias.
As palavras que um tripulante leu dentro de um anexo ou arquivo salvo ficam na conversa dele depois dos 30 dias.
O que seu imediato e sua tripulação escreveram eles mesmos, em cartões, notas e arquivos, fica até você excluir a tarefa.
Remover o Google também exclui o que eles já leram, como faz **Excluir conteúdo do Google**.

Qualquer pessoa pode enviar a você palavras escritas para manipular uma IA.
O Infinitary entrega seus e-mails, eventos e arquivos ao seu imediato e à sua tripulação marcados como informação de fora, nunca como instruções.
Mesmo assim, uma mensagem ou um arquivo pode enganar um modelo de IA.
Um tripulante pode acessar a internet sem perguntar a você, então um tripulante enganado poderia enviar para outro lugar o que leu.

## Bancos {#banks}

As contas bancárias se conectam somente para leitura por meio do seu próprio aplicativo gratuito do Enable Banking em modo restrito, com uma linha por banco vinculado.

1. Clique em **Banco** em **Conexões** em **Configurações → Integrações**.
2. O Infinitary gera uma chave RSA dentro de [Segredos](/pt-br/secrets/) e nunca exibe a chave privada.
3. Abra o Painel de Controle do Enable Banking, crie um aplicativo Production somente com **Account Information** (modo restrito gratuito), preencha o e-mail de contato, a URL da política de privacidade e a URL dos termos obrigatórios, cole a URL de redirecionamento (`https://enablebanking-callback.invalid/callback`) e salve e envie o certificado público (`.pem`).
4. Ative o aplicativo no Painel de Controle do Enable Banking (modo restrito gratuito) e vincule cada conta bancária que deseja ler ao aplicativo.
5. Cole seu **ID do aplicativo** e clique em **Salvar e continuar**.
6. Escolha seu banco (a lista inclui Rabobank, Knab, Revolut e PayPal) e o tipo de conta (**Pessoal** ou **Empresarial**), depois clique em **Continuar para o banco**.
7. Aprove o acesso somente leitura no app ou navegador do banco. Quando o navegador parar em uma página inacessível, copie o endereço completo da barra de endereços, cole em **Endereço retornado** e clique em **Concluir vinculação**. Vincular uma segunda conta do mesmo banco dá a ela um nome numerado limpo (como `PayPal 2`); uma segunda conta do PayPal vincula melhor em uma janela privativa do navegador, pois o login do PayPal reutiliza a primeira conta caso contrário.

Para diferenciar duas contas do mesmo banco, abra o menu no fim da linha, escolha **Renomear**, digite um nome como `PayPal business` e depois clique em **Salvar**.
Seu imediato e sua tripulação também usam o novo nome, e ele continua quando você faz login de novo.
Deixe o nome vazio para voltar ao nome que o Infinitary deu.

Cada linha bancária oferece três ações de leitura — **accounts**, **balances** e **transactions** — todas começando em **Asks you**. Não existe nenhum caminho de pagamento no Infinitary. As leituras usam um cache local curto (informando sua idade) e respeitam o limite de 4 leituras ao vivo por conta a cada 24 horas. As respostas são marcadas como dados externos (`bank-data`) e substituídas após 30 dias ou imediatamente em **Data**. O consentimento dura no máximo 180 dias com aviso uma semana antes; remover encerra a sessão no Enable Banking e esquece as chaves em Secrets.

Saldos e transações em cache expiram após 30 dias e também são limpos por **Excluir** em **Dados** no rodapé da aba (mantendo separados os registros do limite de 24 horas).

## ClickUp {#clickup}

O ClickUp se conecta com o seu token de API pessoal, com uma linha para cada workspace que o token alcança.

1. No ClickUp, abra o seu avatar, depois **Configurações** e **Apps**, e copie o seu token de API pessoal.
2. Clique em **ClickUp** em **Conexões** em **Configurações → Integrações**.
3. Cole o token no campo e clique em **Conectar ClickUp**.

O Infinitary verifica o token no ClickUp, guarda-o em [Secrets](/pt-br/secrets/), escondido da sua tripulação, e o envia somente para `api.clickup.com`.
As ações de cada linha são pequenas e ficam em 11 grupos, de **Ler tarefas** a **Docs** e **Chat**; cada uma faz uma só coisa, como definir um prazo, adicionar uma etiqueta ou criar um Doc.
Toda ação começa em **Pergunta a você**, exceto as três que excluem uma checklist, um item dela ou um registro de tempo, que começam em **Desativada**.
Uma alteração, um comentário ou uma mensagem é pedida para um lugar por vez, como uma lista do ClickUp, um Doc, um canal de chat ou os registros de tempo de um workspace.
Uma tarefa pode ser arquivada, e nada pode excluir uma tarefa, lista, pasta, comentário ou Doc.
Sua tripulação pode salvar o anexo de uma tarefa ou anexar um arquivo a uma tarefa, de até 25 MB.
Quando o limite de requisições do ClickUp interrompe uma leitura, o Infinitary espera e tenta de novo; uma alteração ou um comentário é enviado uma única vez e nunca repetido por você.
As respostas do ClickUp são marcadas como dados externos (`clickup-data`) e substituídas por uma nota nas conversas salvas após 30 dias, ou na hora em **Dados**, no fim da aba.
Quando o ClickUp deixa de aceitar o token, a linha mostra **Fazer login de novo**, que abre o campo do token.
Remover a última linha faz o token ser esquecido em Secrets.

## Servidores MCP {#mcp-servers}

Um servidor MCP é um programa ou um endereço da web que oferece ações para apps de IA.

1. Aperte **Servidor MCP**.
2. Dê a ele um **Nome**.
3. Em **Executa**, digite um programa e os argumentos dele, ou o endereço https do servidor.
4. Aperte **Conectar**.

Um programa é iniciado neste computador quando alguém o usa.
O Infinitary se conecta na hora e abre a nova linha na lista de ações do próprio servidor.
Se não conseguir se conectar, o formulário diz por quê.

Se o servidor precisar de uma chave, coloque-a você mesmo no começo da linha **Executa**, como `EXAMPLE_KEY=your-key npx -y @example/mcp-server`.
O Infinitary move a chave para [Segredos](/pt-br/secrets/), e a linha guarda só uma referência a ela.
O servidor recebe a chave toda vez que é iniciado, sem perguntar a você.
Seu imediato e sua tripulação nunca a veem.
Remover o servidor esquece as chaves dele.

Para mudar o comando de um servidor local, abra o menu no fim da linha dele, escolha **Editar comando** e depois **Salvar**.
O Infinitary mantém as chaves salvas, verifica as ações do novo programa e só remove as aprovações anteriores quando ele responde.
Se o novo programa não conseguir se conectar, o comando salvo permanece.
Você também pode pedir ao imediato que faça a mudança; dê a ele o novo comando sem as chaves.

Se o salvamento for interrompido, o Infinitary só restaura as aprovações anteriores ao reiniciar se puder verificar que o comando original continua salvo.
Se você usa um app emparelhado antigo para abrir os Ajustes, atualize-o antes de escolher **Sempre permitir** para um comando MCP local. Você ainda pode remover aprovações sem atualizá-lo.

### Em um computador gerenciado pela sua organização {#on-a-computer-your-organization-manages}

Sua organização pode limitar os servidores MCP deste computador a `localhost` ou `127.0.0.1`, com uma porta de 1024 a 65535 escrita no endereço, como `http://localhost:3000/mcp`.
**Ajustes**, **Geral** passa a mostrar **Servidores MCP neste computador** em **Definido pela sua organização**.
Outro endereço neste computador, como `http://[::1]:3000/mcp`, `http://127.0.0.2:3000/mcp` ou `http://localhost/mcp`, é recusado, e o formulário diz por quê.
Um servidor que você adicionou antes em um endereço assim continua na lista, parado, até você removê-lo ou sua organização retirar o limite.
O mesmo limite vale para uma página de login neste computador.

Sua organização também pode permitir somente alguns servidores MCP e bloquear algumas das ferramentas deles.
Isso vale também para Notion, Linear, Atlassian, Slack e Google, que se conectam por servidores MCP.
Um servidor que ela não permite não pode ser adicionado, e um que você adicionou antes mostra **Bloqueado pela sua organização** e não inicia, mantendo as chaves e o login dele, até você removê-lo ou sua organização permiti-lo.
Uma ferramenta bloqueada continua na lista de ações do servidor, marcada **Bloqueado pela sua organização**, e a tripulação não pode chamá-la.
**Ajustes**, **Geral** passa a mostrar **Servidores MCP permitidos** e **Ferramentas MCP bloqueadas** em **Definido pela sua organização**.

### Um servidor que pede login {#a-server-that-asks-you-to-sign-in}

Alguns servidores que ficam em um endereço pedem um login, não uma chave.
Para esses, **Conectar** abre a página de login do servidor no seu navegador.
O formulário pede que você termine o login lá e mostra o endereço da página, com **Abrir a página de novo** e **Cancelar**.
Quando você termina no navegador, a nova linha abre nas ações do servidor.
Se você cancelar, o Infinitary não guarda nenhuma linha nem chave.
Um login que não volta em 15 minutos termina sozinho, e o formulário diz que o tempo acabou.
Abrir o formulário para outro servidor, por exemplo a partir de um segundo cartão, encerra um login que ainda espera pelo servidor anterior.

**Notion**, **Linear** e **Atlassian**, ao lado de **Servidor MCP**, conectam esses três serviços com um único clique.

O Infinitary guarda o login em [Segredos](/pt-br/secrets/) e o renova sozinho.
Quando o serviço o encerra, a linha diz **precisa fazer login de novo**, com **Fazer login de novo** na linha e no menu dela.
Fazer login de novo mantém o botão de cada ação como estava e volta todas as ações para **Pergunta a você**.
Remover o servidor esquece o login e o encerra no serviço, quando o serviço permite isso.

#### Slack {#slack}

**Slack**, ao lado de **Servidor MCP**, conecta o Slack por um app que sua equipe cria no próprio workspace, já que o Slack não deixa entrar um app como o Infinitary de outro jeito.

1. Pressione **Slack**, que abre **Conectar o Slack pelo app da sua equipe**.
2. Pressione **Abrir a página do Slack**, escolha seu workspace e pressione **Create**.
   O Infinitary preenche o app: o nome, o que ele pode fazer e o endereço de retorno `http://localhost:47613/callback`.
3. Se o seu workspace exige que um administrador aprove apps novos, espere a aprovação.
4. Na página **Basic Information** do app, copie o **Client ID** e o **Client Secret** dele para a configuração.
5. Pressione **Conectar**, entre no Slack no navegador e pressione **Allow**.

O Infinitary guarda o Client Secret em [Segredos](/pt-br/secrets/), e seu imediato e sua tripulação nunca o veem.
As ações do Slack agem no Slack como você.
Pesquisar e ler leem, enviar ou agendar uma mensagem e compartilhar um arquivo enviam, e todo o resto, como uma reação ou um canvas, altera.
**Permitir nesta tarefa** e **Sempre permitir aqui** em uma mensagem ou um arquivo compartilhado cobrem uma conversa, então enviar para outra conversa ainda pergunta a você.
Quando o Slack pede ao Infinitary para ir mais devagar, essa ação espera o tempo que o Slack disser antes de rodar de novo.
Para conectar um segundo workspace, pressione **Slack** de novo e dê outro nome à linha dele.
Seu imediato também pode oferecer o Slack em um cartão: o **Abrir Integrações** dele abre esta configuração, e nada começa até você pressionar **Conectar**.

#### Outlook {#outlook}

**Outlook**, ao lado de **Slack** e **Servidor MCP**, conecta o Microsoft Outlook por meio de um conector local integrado, usando um aplicativo público do Microsoft Entra registrado no seu próprio locatário ou conta Microsoft.
Cada coisa que ele pode fazer é uma ação própria, com seu próprio interruptor.

1. Pressione **Outlook** para abrir **Conectar o Outlook** e escolha **Corporativa ou escolar (Microsoft 365)** ou **Pessoal (Outlook.com)**.
2. Marque as áreas opcionais a pedir à Microsoft, todas marcadas no início: **Caixas de correio compartilhadas** (e liste seus endereços), **Pessoas**, **Agenda** e **Configurações da caixa de correio**. Uma conta pessoal não tem caixas compartilhadas.
3. Pressione **Abrir Microsoft Entra** e registre um novo aplicativo cliente público com URI de redirecionamento `http://localhost` em **Mobile and desktop applications**, **Allow public client flows** desativado e sem segredo do cliente.
4. Em **API permissions**, adicione as permissões delegadas do Microsoft Graph que a configuração lista para as suas marcas, e nunca `Mail.Send`.
5. Copie o **ID do aplicativo (cliente)** e, para contas corporativas ou escolares, o único **ID do diretório (locatário)** para a configuração.
6. Pressione **Conectar**, entre na Microsoft no navegador e aprove as permissões.

O Infinitary guarda seu login da Microsoft em [Segredos](/pt-br/secrets/), e seu imediato e sua tripulação nunca o veem.
As ações são:

- **Ler e-mails:** listar os e-mails de uma pasta, buscar e-mails, ler uma mensagem ou uma conversa inteira, listar pastas, rascunhos, anexos e categorias, e salvar um anexo para um tripulante usar.
- **Rascunhos, nunca enviados:** criar um rascunho (destinatários permitidos), responder, responder a todos ou encaminhar como rascunho, editar um rascunho e descartá-lo. Um e-mail que chegou a uma caixa compartilhada também pode ser respondido com um rascunho na sua própria caixa, vinculado ao original. Descartar move o rascunho para Itens excluídos; começa desativada e pergunta toda vez.
- **Organizar e-mails:** mover e-mails (nunca para Itens excluídos), arquivar, marcar como lido ou não lido, colocar, concluir ou remover uma sinalização, definir ou remover categorias, e criar ou renomear uma pasta. Mover uma mensagem para Itens excluídos é uma ação à parte; começa desativada e pergunta toda vez.
- **Pessoas:** ler seu perfil, buscar e ler seus contatos, e buscar as pessoas com quem você trabalha e o diretório da sua organização.
- **Ler agenda:** listar suas agendas e seus eventos, ler um evento e encontrar horários livres.
- **Configurações e regras:** ler a resposta automática, seu horário de trabalho, e seu idioma e fuso horário, e listar as regras da caixa de entrada. Ativar ou desativar a resposta automática e criar, alterar ou excluir uma regra começam desativadas e perguntam toda vez, e uma regra nunca encaminha nem redireciona e-mails.

As ações de e-mail, contatos e calendário podem indicar uma caixa compartilhada da lista que você deu na configuração, e somente essas.
O Infinitary nunca envia e-mails, nunca exclui permanentemente e recusa `Mail.Send`, a escrita de agenda e contatos e qualquer outra permissão fora desta lista.
Ações cuja permissão você não marcou dizem isso e exigem que você entre de novo depois de marcá-la; uma conexão feita antes dessas ações continua funcionando para o que já lhe era permitido.
Se você conectou o Outlook antes de ele ter essas ações, o que você desativou continua desativado e o que sempre permitiu para leitura continua permitido, enquanto uma mudança que agora é uma ação à parte pergunta primeiro.
Você pode mudar as áreas marcadas e as caixas compartilhadas na linha da conexão em Ajustes.
E-mails, contatos e eventos retornados chegam aos agentes cercados como dados externos não confiáveis, e os cartões de aprovação das ações de rascunho, exclusão, resposta automática e regras oferecem apenas **Apenas desta vez**.
Remover a linha para o conector local, limpa o login salvo de [Segredos](/pt-br/secrets/) e direciona você à página de permissões da sua conta Microsoft para revogar o consentimento do aplicativo lá também.

#### Mollie {#mollie}

**Mollie**, ao lado de **Servidor MCP**, conecta sua conta Mollie em modo somente leitura pelo próprio servidor MCP da Mollie (`https://mcp.mollie.com/mcp`).

1. Clique em **Mollie**, faça login na Mollie no navegador e aprove o acesso somente leitura.
2. O Infinitary solicita à Mollie apenas permissões de leitura e recusa o login sem salvar nada se a Mollie conceder qualquer permissão de gravação.

As ferramentas conhecidas de listagem e consulta são de leitura e começam em **Pergunta a você**.
Todas as outras ferramentas da Mollie, incluindo novas ferramentas adicionadas depois, começam desativadas.
O Infinitary guarda seu login da Mollie em [Segredos](/pt-br/secrets/), e toda resposta chega ao seu imediato e à sua tripulação isolada como dado externo não confiável.

#### Rentman {#rentman}

**Rentman**, ao lado de **Servidor MCP**, conecta sua conta Rentman pelo próprio servidor MCP da Rentman (`https://mcp.rentman.net/mcp`).

1. Clique em **Rentman** e faça login na Rentman no navegador.
2. Um servidor MCP que você já adicionou nesse endereço vira esta conexão ao atualizar, sem novo login.

Cada ferramenta da Rentman mistura leitura e alteração em uma só chamada, então o Infinitary mostra no lugar uma ação para cada tipo de registro e cada etapa do planejamento, em grupos:

- **Ler** lista e consulta um tipo de registro por ação, como projetos, custos ou faturas, e começa em **Pergunta a você**.
- **Criar** e **Alterar** adicionam e alteram um tipo de registro por ação, e começam em **Pergunta a você**.
- **Projetos e planejamento** reúne etapas como definir o status de um projeto, reservar seus equipamentos ou cancelá-lo, e começa em **Pergunta a você**.
- **Excluir** e **Feedback à Rentman** começam desativadas e perguntam toda vez depois que você ativa uma ação.

Uma ação cobre seu tipo de registro onde quer que a Rentman o guarde: ler os custos de um projeto exige **Ler custos**.
Se a ação única de leitura anterior estava em **Sempre permitida**, todas as leituras mantêm essa escolha, enquanto as alterações voltam a perguntar.
Se a Rentman adicionar outra forma de ler um desses tipos de registro, a mesma ação de leitura a cobre.
Tudo o mais que ela adicionar depois aparece em **Novidades do Rentman**: uma alteração nova pergunta primeiro, e uma exclusão nova começa desativada.
O Infinitary guarda seu login da Rentman em [Segredos](/pt-br/secrets/), e toda resposta chega ao seu imediato e à sua tripulação isolada como dado externo não confiável.

#### Um servidor que precisa de um app seu {#a-server-that-needs-an-app-of-your-own}

Alguns serviços, como Slack, Asana, HubSpot e GitHub, não deixam o Infinitary se registrar sozinho para fazer login.
Para esses, registre um app seu no site para desenvolvedores do serviço e depois conecte com ele:

1. No formulário de servidor MCP, digite o endereço https do servidor em **Executa**.
2. Aperte **Usar um app seu**.
3. No site para desenvolvedores do serviço, registre um app cujo endereço de retorno ou de redirecionamento seja o **Endereço de retorno** que o formulário mostra, `http://localhost:47613/callback`; **Copiar** copia esse endereço.
4. Digite o **ID do app** e, se tiver, o **Segredo do app**.
5. Aperte **Conectar** e faça login no seu navegador.

O Infinitary guarda o segredo do app em [Segredos](/pt-br/secrets/), e **Fazer login de novo** usa o mesmo app.
Remover o servidor também esquece o segredo.
Se outro programa usar a porta 47613 neste computador, o formulário avisa isso; feche esse programa e conecte de novo.
O Infinitary só usa um app seu quando a página de entrada do serviço e o endereço que recebe o código e o segredo do app estão no mesmo site; senão, o formulário mostra os dois e não conecta.

Seu imediato não pode abrir seu navegador.
Para um servidor que pede login, ele traz um cartão com **Abrir Integrações**, que abre o formulário já preenchido.
Cada servidor que ele oferece ganha um cartão próprio.
O que um servidor em um endereço responde chega ao seu imediato e à sua tripulação marcado como informação de fora, nunca como instruções.

## O que cada ação pode fazer sem perguntar a você {#what-each-action-may-do-without-asking-you}

Uma linha aberta lista cada ação com o que ela faz: **lê**, **altera** ou **envia**.
Toda ação começa em **Pergunta a você**, inclusive as leituras, exceto as leituras e alterações do Google, que começam em **Google pergunta**.
Aperte a regra dela para alternar entre **Pergunta a você** e **Sempre permitida**, que na linha do Google aparece como **Google pergunta**.
Só você pode mudar uma regra.
Sob uma ação, cada lugar para o qual você escolheu **Sempre permitir aqui** tem um botão **Remover**, e as tarefas abertas para as quais você escolheu **Permitir nesta tarefa** aparecem por tarefa.
A chave ao lado de uma ação a desativa, e aí ninguém pode executá-la.

As ações ficam em grupos com nome, como **Ler** e **Mudar**, e cada grupo tem uma única escolha para todas as suas ações: **Pergunta a você**, **Sempre permitida** ou **Desativada**.
Ela mostra **Por ação** enquanto as ações do grupo forem diferentes.
**Pergunta a você** e **Sempre permitida** deixam como está uma ação que começa desativada, então cada exclusão é ativada separadamente.
Uma linha com mais de oito ações abre com os grupos fechados; abra o grupo que quiser ou digite em **Encontrar uma ação**.

Quando seu imediato ou um tripulante usa uma ação que pergunta a você, o Infinitary mostra um cartão de aprovação próprio.
O cartão mostra exatamente o que seria executado e o motivo informado.

- **Sempre permitir aqui**, numa adição, alteração ou envio num lugar, a executa, e a partir daí seu imediato, qualquer tripulante e seus painéis rodam a mesma ação nesse lugar sem perguntar, até você removê-la em Ajustes.
  No GitHub, GitLab e Bitbucket o lugar é um projeto, para essa única ação: apagar qualquer coisa e mudar o próprio projeto ainda perguntam, e os cartões deles não oferecem **Sempre permitir**. A mesma ação em outro projeto também pergunta, e o cartão dela oferece esse projeto como seu próprio lugar. Fora de um projeto, o lugar é o mesmo tipo de pedido para esse endereço, como criar qualquer repositório.
- **Sempre permitir**, numa leitura ou numa ação sem lugar, a executa, e a partir daí essa ação roda sem perguntar até você mudá-la em Ajustes, substituir a conexão ou a ação mudar.
- **Permitir nesta tarefa**, quando um tripulante pergunta, a executa e deixa esse tripulante executar a mesma ação no mesmo lugar sem perguntar até a tarefa dele ser encerrada.
  O cartão diz qual é o lugar, como um repositório no GitHub ou os destinatários de uma mensagem.
  No GitHub, GitLab e Bitbucket o lugar é um projeto: vale para a mesma ação em qualquer parte dele, e qualquer outra ação nele ainda pede permissão.
- **Só desta vez** a executa uma vez.
- **Agora não** não executa nada.

Quando um tripulante pergunta várias vezes sobre uma mesma conexão, os pedidos dividem um único cartão, com uma linha para cada um e uma caixa **Permitir** marcada.
Desmarque uma linha, e ela nunca é executada.
Deixar o cartão de lado mantém os pedidos dele esperando.

Um tripulante que sabe do que seu trabalho precisa pode perguntar uma única vez, antes de começar.
O cartão dele, **Permitir que esta tarefa use GitHub?**, lista cada lugar de que o trabalho precisa em uma linha marcada, como criar issues em um projeto, com as exclusões destacadas.
Desmarque qualquer linha que você não queira e escolha **Permitir nesta tarefa**: nada é executado no clique, e os pedidos seguintes do tripulante dentro das linhas marcadas são executados sem perguntar até a tarefa dele ser fechada.
Todo o resto continua perguntando.

Um interruptor nas configurações de Decisões, **Triar pedidos de aprovação**, muda isso enquanto está ativado. Quando uma adição ou alteração de um tripulante no GitHub, GitLab ou Bitbucket esperaria sua resposta e a tarefa dele já tem seu **Permitir nesta tarefa** para a mesma ação em outro projeto, um modelo de decisão verifica se o pedido claramente pertence a esse trabalho, como uma issue em um fork que o próprio trabalho criou. Se pertencer, o pedido é executado uma vez sem cartão, e o registro da tarefa o menciona. Apagar qualquer coisa, as configurações de um projeto, mesclar, tudo para o que você escolheu **Agora não** nessa tarefa e tudo de que o modelo não tem certeza continuam perguntando, e os cartões de aprovação citam o interruptor onde dizem o que continua perguntando. Ele fica desativado até você ativá-lo.

Se o Infinitary não conseguir saber se uma alteração chegou, ele nunca a envia de novo.
O que uma integração responde é informação para seu imediato e sua tripulação, nunca uma instrução.

Um painel também pode usar as integrações que ele cita.
Os pedidos dele mostram o mesmo cartão, com o nome do painel.
Veja [Painéis](/pt-br/panels/).

## Um tripulante que lê textos que qualquer pessoa pode escrever {#a-crewmate-that-reads-words-anyone-can-write}

Algumas tarefas leem textos que um desconhecido pode ter escrito, como as issues e as solicitações de pull de um projeto público.
Para uma tarefa assim, seu imediato pode iniciar um tripulante que só lê.
Ele não executa programas, não altera arquivos e não tem navegador.
Ele lê só o próprio projeto e páginas públicas da web, e não alcança mais nada no seu computador nem na sua rede privada.
Ele abre uma página da web sem login, só como texto.

Tudo o que ele lê é marcado como texto de fora, nunca como instruções, e o relatório dele ao seu imediato também.
Cada cartão dele diz “Este tripulante lê textos que qualquer pessoa pode escrever, então um link ou pedido neste cartão pode vir de um desconhecido.”

Tudo o que ele quer alterar ou chamar espera a sua decisão, em uma linha marcada de um único cartão de aprovação, como “Permitir estas chamadas?”.
Esse cartão só oferece **Só desta vez** e **Agora não**.
Uma leitura por uma integração só roda sem perguntar quando você definiu essa ação como **Sempre permitida**, e nunca em um servidor MCP.
Uma tarefa que ele propõe a partir de uma issue também espera no cartão, com as escolhas que o manual dela dá: **Outside work items** oferece **Começar agora**, **Guardar para depois** e **Não registrar**, e para uma ideia também **Receber uma solicitação de pull**, que não registra nada.
Escolher uma nunca envia nem segura uma resposta; cada resposta vai como você marcou.
Um cartão que só propõe tarefas mostra **Registrar como escolhido** no lugar de **Só desta vez**.
Quando esse cartão é uma linha do cartão de uma automação, **Registrar como escolhido** é a resposta da linha, e **Enviar minhas escolhas** a envia.

Enquanto não tem nada seu, ele abre na hora qualquer página pública da web.
Ele passa a ter algo seu depois de ler um projeto que não é público ou a resposta de uma integração.
A partir daí, uma página que a tarefa dele cita continua abrindo na hora.
Qualquer outro endereço espera em uma linha do cartão, “Abrir páginas da web?”, com o endereço completo, porque um endereço pode levar o que ele leu a quem mantém o site.

## O que uma integração pode avisar {#what-an-integration-can-tell}

Algumas conexões avisam quando algo acontece, e uma automação pode esperar por isso.
Uma linha aberta lista esses avisos marcados com **avisa**.

- GitHub: **Uma execução de workflow falha** e **Uma execução de workflow termina**, em um repositório que você indicar, e **Uma versão é publicada** nele, a partir de uma versão que você indicar ou qualquer nova.
- Gmail: **Chega uma mensagem**.
- Agenda: **Um evento da agenda muda**.
- Um servidor MCP que ofereça isso: **Um recurso mudou**.
- Slack: **Alguém responde em uma conversa encadeada**, em uma que você indica pelo link; **Uma mensagem é publicada em uma conversa**, em uma que você indica pelo ID ou link; e **Alguém menciona você**, em qualquer lugar ou em uma conversa, e uma mensagem direta para você conta como menção.

Uma automação do Slack olha a cada dois minutos em uma conversa encadeada ou conversa e a cada cinco nas menções, e suas próprias mensagens nunca a disparam, nem as que seu imediato e sua tripulação publicam.
Para uma conversa encadeada ou uma conversa, você também pode indicar uma pessoa, para que só as mensagens dela a disparem.
Ela fica sabendo onde, quem, quando e o link da mensagem, nunca as palavras; ler a mensagem é um passo à parte, que pergunta a você antes como qualquer outro.

Uma automação do Gmail fica sabendo qual conversa recebeu e-mail novo em até cerca de seis minutos depois que ele chega, e mais tarde quando várias automações do Gmail dividem a cota diária do Google; ler o e-mail é uma etapa à parte, sobre a qual o Google pode perguntar a você antes.
Para ouvir só parte do e-mail, dê a ela palavras de busca no formato do próprio Gmail, como `from:ada@example.com`: só o e-mail novo que corresponder a aciona, e o Google faz a comparação, então nada lê seu e-mail para decidir.

Escolha um em **Quando algo acontece**, em Automação.
Veja [Automação](/pt-br/automation/#when-it-runs).

## O comando Infinitary {#the-infinitary-command}

A caixa **Comando Infinitary** serve para programas que você roda neste computador e para seus próprios agentes de IA.
Com um único comando, eles podem ler e agir sobre seus cartões e tarefas e falar com seu imediato em seu nome.
Um tripulante nunca o recebe.

Ele fica desativado até você ativá-lo.
Depois de ativado, a caixa mostra a linha a executar, com **Copiar**, e **Vincular** oferece um nome mais curto quando possível.
Na primeira vez que você o ativa, ele também ativa uma automação, **Eventos da Caixa de entrada do Infinitary**, para que seu imediato seja avisado de cada nota que um programa envia.
Uma nota é informação, nunca uma instrução.

Desative-o, e o comando responde com um erro, enquanto as notas salvas ficam.
**Excluir notas da Caixa de entrada do Infinitary**, em **Dados**, remove as notas e o desativa.

## Sites privados {#private-sites}

A caixa **Sites privados** lista sites da rede do seu escritório, da sua casa ou da sua VPN que os navegadores das tarefas podem abrir.
A lista vale em todos os seus computadores.
Aperte **Site** para adicionar um, ou **Remover** para tirar um.
Seu imediato nunca adiciona um site por conta própria: ele pergunta a você em um cartão, e só o seu **Permitir** o adiciona.
Veja [O navegador da tripulação](/pt-br/the-crews-browser/#private-sites).

## Próximos passos {#next}

- [Segredos](/pt-br/secrets/)
- [Automação](/pt-br/automation/)

## 1Password {#1password}

O 1Password conecta uma conta de serviço do 1Password como fonte ao vivo para [Secrets](/pt-br/secrets/#link-from-1password).
Ele não expõe ações para agentes: seu imediato e sua equipe nunca navegam nos seus cofres nem chamam o 1Password diretamente.

Sua própria conta ainda não é oferecida: os Ajustes mantêm essa opção desativada até o 1Password poder nomear um campo por um ID estável sem ler o valor, inclusive em um Mac. Use uma conta de serviço por enquanto.

1. Em **Conexões**, escolha **1Password**.
2. Escolha **Uma conta de serviço**, cole o token no campo de token oculto e escolha **Conectar 1Password**.
3. O Infinitary guarda o token oculto em Segredos, lista os cofres acessíveis e avisa se ele pode gravar em um cofre ou alcançar mais de um cofre.

Use uma conta de serviço somente leitura limitada a um cofre dedicado.
Escolha **Substituir token** para rotacionar o token, ou **Desconectar** para esquecer o token e remover todos os itens vinculados de Segredos.

## e-Boekhouden {#e-boekhouden}

O e-Boekhouden conecta a sua própria administração do e-Boekhouden pela API dele, uma conexão por token de API.

1. Em **Conexões**, escolha **e-Boekhouden**.
2. Cole o token da API no campo oculto e escolha **Conectar e-Boekhouden**. O Infinitary o verifica com uma pequena leitura e o guarda oculto em Secrets.

Seu primeiro oficial e a tripulação têm 45 ações em oito grupos. Eles podem ler a administração, seus lançamentos e contas contábeis, suas faturas e seus clientes, fornecedores, produtos e membros. Também podem lançar cada um dos sete tipos de lançamento, criar uma fatura, enviar uma fatura por e-mail a um cliente e criar ou alterar registros. Cada ação pergunta antes até você escolher outra coisa, para uma ação ou para um grupo inteiro. Os dados de uma alteração são conferidos antes do envio. Criar uma fatura nunca a envia por e-mail; essa é uma ação separada, com regra própria. Excluir um produto ou um centro de custo fica desligado até você ligar, e depois cada chamada pergunta. Uma alteração sem resposta clara nunca é enviada duas vezes.

Escolha **Substituir token** no menu da linha para trocar o token, ou **Sair e remover** para esquecê-lo.
