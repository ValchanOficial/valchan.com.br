---
date: 2026-12-19
title: "Filas e jobs no Node: processando em segundo plano sem travar a API"
description: "Como uso BullMQ com Redis no NestJS para tirar e-mail, relatório e webhook do caminho da requisição: retry com backoff, idempotência, jobs agendados e monitoramento de falhas."
category: "Carreira"
image: "/assets/img/cover/cover2.png"
---

Trabalho com Node e NestJS no back-end, e um padrão se repete em quase todo projeto: a requisição faz o trabalho principal rapidinho, mas fica presa esperando o resto. Criar o pedido leva 80ms; enviar o e-mail de confirmação, gerar o PDF e avisar o sistema parceiro via webhook levam segundos — e se qualquer um deles falhar, o usuário recebe erro por algo que já deu certo.

A saída é tirar esse trabalho do caminho da requisição e colocar numa **fila**: a API registra o pedido, enfileira as tarefas e responde. Um processo trabalhador (worker) consome a fila em segundo plano, com retry quando algo falha. Neste post mostro como faço isso com [BullMQ](https://docs.bullmq.io/) e Redis no NestJS.

## 1. O que merece ir para a fila

Nem tudo precisa de fila. Minha regra: se a tarefa é **lenta, pode falhar por motivo externo e o usuário não precisa do resultado na hora**, ela vai para a fila. Os casos clássicos:

- **E-mail e notificação**: depende de provedor externo, pode demorar, pode falhar temporariamente.
- **Relatório e exportação**: gerar um CSV de 100 mil linhas não pode segurar uma requisição HTTP aberta.
- **Webhook para terceiros**: o servidor do parceiro pode estar fora do ar; quem tem que esperar é a fila, não o meu usuário.
- **Processamento pesado**: redimensionar imagem, transcodificar, sincronizar com outro sistema.

O contrário também vale: se o usuário precisa da resposta para continuar, isso fica na requisição.

## 2. Configurando o BullMQ no NestJS

O pacote atual é o `@nestjs/bullmq` (o `@nestjs/bull` antigo é do Bull v3, outra biblioteca — misturar os dois é fonte clássica de confusão). A configuração tem duas partes: a conexão com o Redis, uma vez só, e o registro de cada fila.

```ts
// src/app.module.ts
import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { PedidosModule } from "./pedidos/pedidos.module";

@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host: process.env.REDIS_HOST ?? "localhost",
        port: Number(process.env.REDIS_PORT ?? 6379),
      },
    }),
    PedidosModule,
  ],
})
export class AppModule {}
```

```ts
// src/pedidos/pedidos.module.ts
import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { PedidosService } from "./pedidos.service";
import { EmailsProcessor } from "./emails.processor";

@Module({
  imports: [BullModule.registerQueue({ name: "emails" })],
  providers: [PedidosService, EmailsProcessor],
})
export class PedidosModule {}
```

## 3. Produzindo e consumindo jobs

Quem produz injeta a fila com `@InjectQueue` e adiciona o job. Repare que o payload é **só o identificador**: o worker busca os dados atuais no banco quando for processar. Payload grande ou com objeto inteiro envelhece na fila e vira dado desatualizado.

```ts
// src/pedidos/pedidos.service.ts
import { Injectable } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";

export type EmailPedidoJob = { pedidoId: string };

@Injectable()
export class PedidosService {
  constructor(
    @InjectQueue("emails")
    private readonly emails: Queue<EmailPedidoJob>,
  ) {}

  async confirmarPedido(pedidoId: string) {
    // ... grava o pedido como confirmado no banco ...

    await this.emails.add(
      "confirmacao",
      { pedidoId },
      {
        // mesmo pedido confirmado duas vezes = um e-mail só
        jobId: `confirmacao-${pedidoId}`,
        attempts: 5,
        backoff: { type: "exponential", delay: 5_000 },
        removeOnComplete: { age: 24 * 3600 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    );
  }
}
```

Quem consome é um processor: uma classe com `@Processor` que estende `WorkerHost` e implementa `process`. (No Bull antigo existia o decorator `@Process`; no BullMQ, o método `process` da classe é o ponto de entrada — se o job tem variações, eu diferencio pelo `job.name`.)

```ts
// src/pedidos/emails.processor.ts
import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Job } from "bullmq";
import { EmailPedidoJob } from "./pedidos.service";

@Processor("emails", { concurrency: 5 })
export class EmailsProcessor extends WorkerHost {
  async process(job: Job<EmailPedidoJob>): Promise<void> {
    const { pedidoId } = job.data;

    // busca o estado atual: se o pedido foi cancelado
    // enquanto o job esperava, não envia nada
    const pedido = await this.buscarPedido(pedidoId);
    if (!pedido || pedido.status !== "confirmado") return;
    if (pedido.emailConfirmacaoEnviadoEm) return; // já foi

    await this.enviarEmailConfirmacao(pedido);
    await this.marcarEmailEnviado(pedidoId);
  }

  private async buscarPedido(_id: string) {
    // consulta no banco (omitida)
    return null as null | {
      id: string;
      status: string;
      emailConfirmacaoEnviadoEm: Date | null;
    };
  }

  private async enviarEmailConfirmacao(_pedido: unknown) {
    // chamada ao provedor de e-mail (omitida)
  }

  private async marcarEmailEnviado(_id: string) {
    // update no banco (omitido)
  }
}
```

O `concurrency: 5` diz quantos jobs esse worker processa ao mesmo tempo. Sem isso, o padrão é um por vez — que pode ser exatamente o que você quer para não derrubar um serviço externo, mas precisa ser uma escolha, não um acidente.

## 4. Retry com backoff — e o que não deve repetir

O `attempts: 5` com backoff exponencial faz o BullMQ tentar de novo esperando 5s, 10s, 20s, 40s entre as tentativas. Isso resolve a falha transitória clássica: provedor fora do ar por um minuto, rede piscando, banco ocupado.

Mas retry só é seguro se o job for **idempotente**: executar duas vezes produz o mesmo efeito que executar uma. Fila entrega *pelo menos uma vez* — o worker pode cair depois de enviar o e-mail e antes de marcar o job como concluído, e aí o job roda de novo. Eu me protejo em duas camadas:

- **`jobId` determinístico** na produção (`confirmacao-${pedidoId}`): enquanto o job existe na fila, adicionar outro com o mesmo id não duplica. Mas atenção: depois que o job concluído é removido, o id fica livre — por isso ele não basta sozinho.
- **Verificação no banco** no consumo: antes de enviar, confiro `emailConfirmacaoEnviadoEm`; depois de enviar, marco. Se o job repetir, ele vê a marca e sai sem fazer nada. Para operações mais críticas, o equivalente é uma constraint única no banco.

E o outro lado: erro que **não** vai se resolver tentando de novo — e-mail inválido, pedido inexistente — não deve gastar as 5 tentativas. Nesses casos eu retorno sem lançar (como no `if` do processor) ou lanço `UnrecoverableError` do BullMQ, que manda o job direto para falhado.

## 5. Jobs agendados

Tarefa que roda em horário certo — limpar sessões expiradas, fechar o faturamento do dia — entra na mesma fila como job repetido, com padrão cron:

```ts
await this.manutencao.add(
  "limpar-sessoes",
  {},
  {
    repeat: { pattern: "0 3 * * *", tz: "America/Sao_Paulo" },
    jobId: "limpar-sessoes-diario",
  },
);
```

Dois cuidados: o `tz` explícito (servidor em UTC rodando "às 3h" no fuso errado é um clássico) e registrar o agendamento uma única vez, para não acumular duplicados a cada deploy. Para tarefa única no futuro, é o mesmo `add` com `delay` em milissegundos.

## 6. Monitoramento: job falhado não pode ser silencioso

O maior risco de fila é a falha invisível: a API respondeu sucesso, o job falhou 5 vezes, e ninguém ficou sabendo. Três coisas me protegem:

- **Manter os falhados por um tempo** (`removeOnFail` com idade, como no exemplo) para poder inspecionar e reprocessar, em vez de sumir na hora.
- **Ouvir o evento de falha** e alertar quando um job esgota as tentativas. Com `QueueEvents` do BullMQ, ou o decorator `@OnWorkerEvent('failed')` no processor, eu registro o erro com `job.id`, nome e payload — e mando para o mesmo canal de alerta dos erros da API.
- **Olhar a fila**: Bull Board ou métricas simples (jobs esperando, idade do mais antigo, taxa de falha) mostram o problema antes do usuário — fila crescendo sem parar é worker parado ou lento demais.

Quando um job falha de vez e precisa de intervenção humana, ele fica no conjunto de falhados como uma espécie de *dead letter queue*: dá para corrigir a causa e reprocessar com `job.retry()`, em vez de perder a tarefa.

## Armadilhas que já me pegaram

- **Payload com objeto inteiro ou dado sensível.** O job fica salvo no Redis; senha, token e dado pessoal não têm que morar lá. Payload mínimo, só id, e o worker busca o resto.
- **Esperar o job dentro da requisição.** Se eu dou `await job.waitUntilFinished()`, voltei a travar a API — só que com mais peças. Quem precisa do resultado na hora não devia estar na fila.
- **Achar que fila é exatamente-uma-vez.** Não é: é pelo-menos-uma-vez. Sem idempotência, retry vira e-mail duplicado e cobrança duplicada.
- **Worker no mesmo processo sem pensar.** Para começar, tudo bem; mas job pesado de CPU no processo da API rouba o event loop dela. Quando a carga cresce, o worker vira um processo separado, escalável por conta própria — o código do processor não muda.
- **Redis sem persistência.** Se o Redis reinicia e perde a fila, os jobs somem e ninguém sabe. Em produção, Redis com AOF ligado e memória dimensionada para a fila — e fila não é banco de dados: job concluído se remove.
- **Job longo demais sem ajuste.** Job que demora muito pode ser considerado travado (*stalled*) e reprocessado em paralelo. Tarefa longa se quebra em pedaços menores ou se ajusta o `lockDuration` com consciência.

## Conclusão

Fila não é complexidade gratuita: é a diferença entre "a requisição espera tudo dar certo" e "cada parte falha e se recupera no seu ritmo". Com BullMQ no NestJS, o desenho que uso é sempre o mesmo — payload mínimo com id, retry com backoff para falha transitória, idempotência garantida no banco, agendamento com fuso explícito e alerta quando um job desiste. A API responde rápido, e o trabalho pesado acontece atrás, sem travar ninguém.

E você, qual tarefa ainda está segurando a sua requisição?
