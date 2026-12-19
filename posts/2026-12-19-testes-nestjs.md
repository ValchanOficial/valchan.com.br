---
date: 2026-12-19
title: "Testes no NestJS: unitário e e2e sem dor"
description: "Como testo NestJS sem sofrimento: unitário de service com mock de repository usando Jest e TestingModule, e2e com supertest e app de teste, o que vale testar e as armadilhas que já me pegaram."
category: "Carreira"
image: "/assets/img/cover/cover2.png"
---

Quando comecei a testar aplicações NestJS, meu erro foi tentar testar tudo do mesmo jeito: subia a aplicação inteira para conferir uma regra de negócio simples, o teste demorava, quebrava por motivo bobo e eu passava a ignorar a suíte. Hoje eu separo em duas camadas com trabalhos bem diferentes. O **teste unitário** confere a lógica de um service isolado, com as dependências mockadas. O **teste e2e** confere que as peças se encaixam: rota, pipe, guard, controller e resposta HTTP. Neste post mostro os dois com Jest, do jeito que uso no dia a dia.

## 1. O que testar (e o que não testar)

Antes do código, a decisão que mais economiza tempo:

- **Testo regra de negócio**: cálculo, validação que depende de estado, "pedido cancelado não pode ser pago", erro lançado quando algo não existe.
- **Testo o contrato HTTP no e2e**: status code, formato da resposta, rota protegida sem token retorna 401.
- **Não testo o framework**: não preciso provar que o NestJS injeta dependência ou que o TypeORM faz `save`. Isso já é testado por quem fez a biblioteca.
- **Não testo getter bobo nem DTO sem lógica.** Cobertura de 100% com teste vazio é só um número bonito no relatório.

A pergunta que faço antes de escrever um teste é: "se isso quebrar, eu quero ser avisada?" Se a resposta for não, o teste não entra.

## 2. Unitário: service isolado com mock de repository

Imagine um `PedidosService` que cria um pedido e busca por id, usando o repository do TypeORM:

```ts
// src/pedidos/pedidos.service.ts
import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Pedido } from "./pedido.entity";

@Injectable()
export class PedidosService {
  constructor(
    @InjectRepository(Pedido)
    private readonly pedidos: Repository<Pedido>,
  ) {}

  async criar(clienteId: string, totalCentavos: number): Promise<Pedido> {
    const pedido = this.pedidos.create({
      clienteId,
      totalCentavos,
      status: "pendente",
    });
    return this.pedidos.save(pedido);
  }

  async buscarPorId(id: string): Promise<Pedido> {
    const pedido = await this.pedidos.findOne({ where: { id } });
    if (!pedido) {
      throw new NotFoundException(`Pedido ${id} não encontrado.`);
    }
    return pedido;
  }
}
```

No teste, eu **não** conecto no banco. Uso o `TestingModule` do NestJS para montar só esse service, trocando o repository por um mock — um objeto com os mesmos métodos, controlados por mim:

```ts
// src/pedidos/pedidos.service.spec.ts
import { NotFoundException } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { Pedido } from "./pedido.entity";
import { PedidosService } from "./pedidos.service";

describe("PedidosService", () => {
  let service: PedidosService;
  let repository: {
    create: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
  };

  beforeEach(async () => {
    repository = {
      create: jest.fn((dados) => ({ id: "pedido-1", ...dados })),
      save: jest.fn(async (pedido) => pedido),
      findOne: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PedidosService,
        { provide: getRepositoryToken(Pedido), useValue: repository },
      ],
    }).compile();

    service = module.get(PedidosService);
  });

  it("cria pedido com status pendente", async () => {
    const pedido = await service.criar("cliente-1", 15000);

    expect(pedido.status).toBe("pendente");
    expect(pedido.totalCentavos).toBe(15000);
    expect(repository.save).toHaveBeenCalledTimes(1);
  });

  it("lança NotFoundException quando o pedido não existe", async () => {
    repository.findOne.mockResolvedValue(null);

    await expect(service.buscarPorId("inexistente")).rejects.toThrow(
      NotFoundException,
    );
  });

  it("retorna o pedido quando ele existe", async () => {
    const existente = { id: "pedido-1", status: "pago" } as Pedido;
    repository.findOne.mockResolvedValue(existente);

    await expect(service.buscarPorId("pedido-1")).resolves.toBe(existente);
    expect(repository.findOne).toHaveBeenCalledWith({
      where: { id: "pedido-1" },
    });
  });
});
```

Três coisas para reparar:

- **`getRepositoryToken(Pedido)`** é o token que o `@InjectRepository(Pedido)` usa por baixo dos panos. É com ele que eu substituo o repository de verdade pelo mock, sem tocar no service.
- **O mock é recriado no `beforeEach`.** Cada teste começa limpo: nenhum `mockResolvedValue` vaza de um teste para o outro. Esse vazamento é a causa número um de "passa sozinho, falha na suíte".
- **Eu testo comportamento, não implementação.** O que importa é o status `pendente` e a exceção lançada. Se eu refatorar o service por dentro mantendo o comportamento, o teste continua verde — que é exatamente o que eu quero.

O mesmo padrão vale para qualquer provider: serviço externo, fila, outro service. No `providers` do `TestingModule`, troco a classe real por `{ provide: Token, useValue: mock }` e o resto não muda.

## 3. E2E: a aplicação inteira, via HTTP

O unitário não pega erro de rota errada, pipe esquecido ou guard não aplicado. Para isso, o e2e sobe a aplicação de verdade — com `supertest` fazendo requisições HTTP contra ela, sem precisar de porta aberta:

```ts
// test/pedidos.e2e-spec.ts
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../src/app.module";

describe("Pedidos (e2e)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    // o e2e precisa da MESMA configuração do main.ts,
    // senão você testa uma aplicação que não existe em produção
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("POST /pedidos cria e retorna 201", async () => {
    const response = await request(app.getHttpServer())
      .post("/pedidos")
      .send({ clienteId: "cliente-1", totalCentavos: 15000 })
      .expect(201);

    expect(response.body.status).toBe("pendente");
    expect(response.body.id).toBeDefined();
  });

  it("POST /pedidos com total negativo retorna 400", async () => {
    await request(app.getHttpServer())
      .post("/pedidos")
      .send({ clienteId: "cliente-1", totalCentavos: -1 })
      .expect(400);
  });

  it("GET /pedidos/:id inexistente retorna 404", async () => {
    await request(app.getHttpServer())
      .get("/pedidos/00000000-0000-0000-0000-000000000000")
      .expect(404);
  });
});
```

Repare que o e2e testa **poucos caminhos, mas os caminhos inteiros**: o feliz, um erro de validação e um não-encontrado. A regra fina ("não pode pagar pedido cancelado") já está coberta no unitário, onde é barata. Se eu repetir cada regra no e2e, a suíte fica lenta e ninguém roda.

Um detalhe que me mordeu: o `ValidationPipe` configurado no `main.ts` **não** vem automaticamente para o teste. Se a configuração global mora só no `main.ts`, o e2e roda sem ela e o teste de 400 falha — ou pior, passa em teste e quebra em produção. Minha solução é extrair uma função `configureApp(app)` usada pelos dois lados.

Sobre o banco no e2e: uso um banco de teste separado (um container descartável, por exemplo), com as migrations rodadas e as tabelas limpas entre os arquivos de teste. Nunca o banco de desenvolvimento, e **jamais** o de produção — parece óbvio, mas já vi `.env` de teste apontando para o lugar errado.

## Armadilhas que já me pegaram

- **Mock demais.** Se eu mocko o repository, o service vizinho, o mapper e o relógio, o teste só prova que o mock funciona. Mocko a borda (banco, HTTP externo, fila) e deixo a lógica real rodar.
- **Banco real no unitário.** Teste unitário que precisa de banco é lento, instável e depende de dado que alguém deixou lá. Banco é assunto do e2e, e só dele.
- **Teste que depende de ordem.** Se o teste B só passa depois do teste A, eles estão compartilhando estado. `beforeEach` recriando mocks e limpeza de tabelas no e2e resolvem quase tudo.
- **Não fechar a aplicação no e2e.** Sem `app.close()` no `afterAll`, o Jest fica pendurado esperando conexão aberta e a suíte "trava" no fim.
- **Testar o mock em vez do comportamento.** `expect(repository.save).toHaveBeenCalled()` sozinho não garante nada sobre o resultado. Afirmo primeiro o retorno, depois — se fizer sentido — a chamada.
- **Data e hora de verdade no teste.** Regra que depende de "hoje" quebra na virada do mês. Injeto um relógio ou uso `jest.useFakeTimers()` para controlar o tempo.

## Conclusão

Teste bom no NestJS não é o que cobre tudo: é o que me avisa rápido quando algo importante quebra. Unitário isolado com mock na borda para a regra de negócio, e2e enxuto com supertest para o contrato HTTP, e nada de testar o framework. Com essa divisão, a suíte roda em segundos e eu confio nela — que é o ponto inteiro de ter testes.

E você, qual camada de teste te dá mais dor de cabeça hoje: o unitário cheio de mock ou o e2e que demora uma eternidade?
