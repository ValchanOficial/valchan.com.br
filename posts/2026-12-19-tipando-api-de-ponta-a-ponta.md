---
date: 2026-12-19
title: "Tipando API de ponta a ponta: do NestJS ao React"
description: "Como compartilho o contrato de uma API entre NestJS e React com TypeScript e Zod: DTO validado em runtime, cliente tipado, erro tipado e resposta como discriminated union."
category: "Carreira"
image: "/assets/img/cover/cover2.png"
---

Sou desenvolvedora full-stack e trabalho com TypeScript dos dois lados: React no front, Node e NestJS no back. O bug que mais me irrita não é o erro de lógica — é a divergência de contrato: o back muda um campo, o front continua esperando o formato antigo, e o TypeScript não reclama de nada, porque cada lado tem o seu próprio tipo, escrito à mão, em arquivos diferentes.

A solução que uso hoje é simples de explicar: **um contrato só, compartilhado, que vale em tempo de compilação e em runtime**. Neste post eu mostro o fluxo completo com um endpoint de pedidos, do DTO no NestJS até o componente React. A ferramenta de validação é o [Zod](https://zod.dev/), porque o schema dele gera o tipo do TypeScript — eu escrevo o formato uma vez só.

## 1. O contrato compartilhado

Num monorepo, deixo os contratos num pacote próprio (por exemplo, `packages/contracts`), que front e back importam. Se o seu projeto não é monorepo, o mesmo arquivo pode viver num pacote interno publicado — o importante é existir **uma** fonte da verdade.

```ts
// packages/contracts/src/pedidos.ts
import { z } from "zod";

export const itemPedidoSchema = z.object({
  produtoId: z.string().uuid(),
  quantidade: z.number().int().positive(),
});

export const criarPedidoSchema = z
  .object({
    clienteId: z.string().uuid(),
    itens: z.array(itemPedidoSchema).min(1),
    cupom: z.string().trim().min(1).optional(),
  })
  .strict(); // campo desconhecido = erro, não silêncio

export type CriarPedidoDTO = z.infer<typeof criarPedidoSchema>;

export const statusPedidoSchema = z.enum([
  "pendente",
  "pago",
  "cancelado",
]);

export const pedidoSchema = z.object({
  id: z.string().uuid(),
  clienteId: z.string().uuid(),
  status: statusPedidoSchema,
  // dinheiro em centavos, inteiro: nada de float para preço
  totalCentavos: z.number().int().nonnegative(),
  // JSON não tem Date: no contrato, data é string ISO
  criadoEm: z.string().datetime(),
});

export type Pedido = z.infer<typeof pedidoSchema>;
export type StatusPedido = z.infer<typeof statusPedidoSchema>;
```

Repare em três decisões aí:

- **`z.infer` gera o tipo a partir do schema.** Se eu mudar o schema, o tipo muda junto. Não existe "atualizei o DTO mas esqueci a interface".
- **`.strict()` rejeita campo desconhecido.** Se o front mandar `cupomDesconto` em vez de `cupom`, o erro aparece na hora, em vez de o cupom ser ignorado em silêncio.
- **O contrato descreve o JSON, não o objeto interno.** `criadoEm` é `string`, porque é isso que atravessa a rede. Converter para `Date` é trabalho de quem consome, na borda.

Também defino no contrato o formato do erro e o resultado da chamada como uma **discriminated union** — ou deu certo e tem `data`, ou deu errado e tem `error`. Nunca os dois, nunca nenhum:

```ts
// packages/contracts/src/api.ts
import { z } from "zod";

export const apiErrorSchema = z.object({
  code: z.enum(["VALIDACAO", "NAO_ENCONTRADO", "CONFLITO", "INTERNO"]),
  message: z.string(),
  details: z.array(z.string()).optional(),
});

export type ApiError = z.infer<typeof apiErrorSchema>;

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiError };
```

O campo `ok` é o discriminante: quando o TypeScript vê `if (result.ok)`, ele sabe que dentro do bloco existe `data` — e que `error` não existe. Isso elimina uma classe inteira de `result.data?.algumaCoisa` defensivo espalhado pelo front.

## 2. No back: DTO validado em runtime no NestJS

Tipo de TypeScript **não valida nada em runtime**: ele some na compilação. Quem garante que o JSON que chegou tem o formato do contrato é o schema, rodando num pipe do NestJS:

```ts
// apps/api/src/common/zod-validation.pipe.ts
import {
  ArgumentMetadata,
  BadRequestException,
  PipeTransform,
} from "@nestjs/common";
import { ZodType } from "zod";

export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown, _metadata: ArgumentMetadata): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        code: "VALIDACAO",
        message: "Dados inválidos.",
        details: result.error.issues.map(
          (issue) => `${issue.path.join(".")}: ${issue.message}`,
        ),
      });
    }
    return result.data;
  }
}
```

E o controller fica enxuto — o parâmetro já chega validado e tipado:

```ts
// apps/api/src/pedidos/pedidos.controller.ts
import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import {
  criarPedidoSchema,
  CriarPedidoDTO,
  Pedido,
} from "@meuapp/contracts";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { PedidosService } from "./pedidos.service";

@Controller("pedidos")
export class PedidosController {
  constructor(private readonly pedidos: PedidosService) {}

  @Post()
  @HttpCode(201)
  criar(
    @Body(new ZodValidationPipe(criarPedidoSchema)) dto: CriarPedidoDTO,
  ): Promise<Pedido> {
    return this.pedidos.criar(dto);
  }
}
```

Dois detalhes que fazem diferença:

- **O retorno é anotado como `Promise<Pedido>`.** Se o service tentar devolver um campo a mais, ou esquecer o `totalCentavos`, o erro é de compilação — não um bug que o front descobre depois.
- **O erro de validação já nasce no formato do contrato** (`code`, `message`, `details`). Para os outros erros HTTP, uso um exception filter global que traduz `HttpException` para esse mesmo formato, assim o front só conhece **um** formato de erro, venha ele de onde vier.

## 3. No front: cliente tipado que valida a resposta

No front, o erro clássico é este:

```ts
const pedido = (await response.json()) as Pedido; // mentira tipada
```

O `as` não confere nada: ele só manda o TypeScript calar a boca. Se o back mudar o formato, o cast continua "funcionando" e o erro explode longe dali, num `undefined` qualquer. Em vez disso, meu cliente genérico recebe o schema da resposta e valida o JSON que chegou:

```ts
// apps/web/src/api/client.ts
import {
  apiErrorSchema,
  ApiResult,
} from "@meuapp/contracts";
import { ZodType } from "zod";

const API_URL = import.meta.env.VITE_API_URL as string;

export async function apiPost<TBody, TResponse>(
  path: string,
  body: TBody,
  responseSchema: ZodType<TResponse>,
): Promise<ApiResult<TResponse>> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return {
      ok: false,
      error: { code: "INTERNO", message: "Sem conexão com o servidor." },
    };
  }

  const json: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const erro = apiErrorSchema.safeParse(
      (json as { error?: unknown } | null)?.error ?? json,
    );
    return {
      ok: false,
      error: erro.success
        ? erro.data
        : { code: "INTERNO", message: "Erro inesperado do servidor." },
    };
  }

  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) {
    // O back respondeu fora do contrato: melhor falhar aqui,
    // com mensagem clara, do que quebrar na renderização.
    return {
      ok: false,
      error: { code: "INTERNO", message: "Resposta fora do contrato." },
    };
  }

  return { ok: true, data: parsed.data };
}
```

A chamada do endpoint vira uma funçãozinha tipada dos dois lados — entra `CriarPedidoDTO`, sai `ApiResult<Pedido>`:

```ts
// apps/web/src/api/pedidos.ts
import {
  criarPedidoSchema,
  CriarPedidoDTO,
  pedidoSchema,
  Pedido,
  ApiResult,
} from "@meuapp/contracts";
import { apiPost } from "./client";

export function criarPedido(
  dto: CriarPedidoDTO,
): Promise<ApiResult<Pedido>> {
  // validar antes de enviar pega erro de formulário sem ir à rede;
  // o back valida de novo, porque nunca confia no cliente
  const parsed = criarPedidoSchema.safeParse(dto);
  if (!parsed.success) {
    return Promise.resolve({
      ok: false,
      error: {
        code: "VALIDACAO",
        message: "Confira os dados do pedido.",
        details: parsed.error.issues.map((issue) => issue.message),
      },
    });
  }
  return apiPost("/pedidos", parsed.data, pedidoSchema);
}
```

## 4. No componente: estado como discriminated union

Com o resultado tipado, o estado da tela segue o mesmo desenho. Em vez de três booleanos soltos (`carregando`, `erro`, `pedido`) que podem se contradizer, um estado só, com variantes:

```tsx
import { useState } from "react";
import { CriarPedidoDTO, Pedido } from "@meuapp/contracts";
import { criarPedido } from "../api/pedidos";

type Estado =
  | { tipo: "ocioso" }
  | { tipo: "enviando" }
  | { tipo: "sucesso"; pedido: Pedido }
  | { tipo: "erro"; mensagem: string };

export function BotaoFinalizarPedido({ dto }: { dto: CriarPedidoDTO }) {
  const [estado, setEstado] = useState<Estado>({ tipo: "ocioso" });

  async function aoClicar() {
    setEstado({ tipo: "enviando" });
    const result = await criarPedido(dto);
    if (result.ok) {
      setEstado({ tipo: "sucesso", pedido: result.data });
    } else {
      setEstado({ tipo: "erro", mensagem: result.error.message });
    }
  }

  switch (estado.tipo) {
    case "ocioso":
      return <button onClick={aoClicar}>Finalizar pedido</button>;
    case "enviando":
      return <button disabled>Enviando…</button>;
    case "sucesso":
      return <p>Pedido {estado.pedido.id} criado! 🎉</p>;
    case "erro":
      return (
        <>
          <p>{estado.mensagem}</p>
          <button onClick={aoClicar}>Tentar de novo</button>
        </>
      );
  }
}
```

O `switch` é exaustivo: se amanhã eu adicionar um estado novo e esquecer de tratar, o TypeScript aponta o componente. E dentro de `case "sucesso"`, `estado.pedido` existe com certeza — sem `?.`, sem `!`, sem torcida.

## Armadilhas que já me pegaram

- **`any` na borda da API.** Um `response.json()` sem tipo contamina tudo que encosta nele. Minha regra: JSON que chega é `unknown` até passar por um schema.
- **Cast com `as` para "resolver" o erro.** Cast não valida; só esconde. Se o tipo não bate, ou o contrato está errado, ou o dado está errado — e eu quero saber qual dos dois.
- **Duplicar o tipo no front e no back.** É a divergência esperando para acontecer. Se não dá para compartilhar o pacote, gero os tipos do front a partir do OpenAPI do back — mas nunca escrevo os dois à mão.
- **Confundir opcional com `null`.** `cupom?: string` (pode não vir) é diferente de `cupom: string | null` (vem, podendo ser nulo). O schema obriga a escolher, e a escolha fica registrada no contrato.
- **Achar que tipo substitui validação.** O TypeScript protege o código que eu escrevo; o Zod protege do dado que chega. Preciso dos dois, cada um no seu lugar.
- **Mudar o contrato sem versionar.** Renomear campo é breaking change. Com o contrato compartilhado, o erro de compilação aparece nos dois lados na hora — que é exatamente o comportamento que eu quero.

## Conclusão

Tipar a API de ponta a ponta não é sobre escrever mais tipos: é sobre escrever **um** contrato e deixar as ferramentas cobrarem os dois lados. Schema compartilhado, validação em runtime no NestJS, cliente que confere a resposta no React e erro com formato único. Quando algo diverge, o erro aparece na compilação ou na borda — nunca na tela do usuário.

E você, como mantém front e back falando a mesma língua?
