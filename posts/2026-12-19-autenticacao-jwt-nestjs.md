---
date: 2026-12-19
title: "Autenticação com JWT no NestJS: do login ao guard"
description: "O fluxo completo de autenticação JWT no NestJS: login com bcrypt, emissão de access token, JwtStrategy com Passport, guard global com rotas públicas, decorator @CurrentUser, refresh token com rotação e as armadilhas de segurança."
category: "Carreira"
image: "/assets/img/cover/cover2.png"
---

Autenticação é aquele assunto em que "funcionando" e "seguro" são coisas bem diferentes. Já vi login que aceitava a senha certa, gerava token, protegia a rota — e guardava a senha em texto puro no banco. Neste post eu mostro o fluxo que uso no NestJS, do cadastro com hash até o guard protegendo as rotas, passando por refresh token. A ideia é você sair daqui com um desenho completo e consistente, não com pedaços soltos de tutorial.

## 1. Senha nunca é guardada: é hash

A primeira regra: **o banco nunca vê a senha**. O que guardo é o hash gerado pelo bcrypt, que já inclui o salt e é propositalmente lento — o que atrapalha força bruta se o banco vazar.

```ts
// src/users/users.service.ts
import { ConflictException, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import * as bcrypt from "bcrypt";
import { Repository } from "typeorm";
import { User } from "./user.entity";

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
  ) {}

  async cadastrar(email: string, senha: string): Promise<User> {
    const existente = await this.users.findOne({ where: { email } });
    if (existente) {
      throw new ConflictException("E-mail já cadastrado.");
    }

    const passwordHash = await bcrypt.hash(senha, 12);
    const user = this.users.create({ email, passwordHash });
    return this.users.save(user);
  }

  findByEmail(email: string): Promise<User | null> {
    return this.users.findOne({ where: { email } });
  }

  findById(id: string): Promise<User | null> {
    return this.users.findOne({ where: { id } });
  }

  async atualizarRefreshTokenHash(
    id: string,
    refreshTokenHash: string | null,
  ): Promise<void> {
    await this.users.update(id, { refreshTokenHash });
  }
}
```

O `12` é o custo do bcrypt: cada incremento dobra o tempo de cálculo. Custo entre 10 e 12 é o equilíbrio comum hoje — rápido o bastante para o login não parecer travado, lento o bastante para encarecer um ataque.

## 2. Login e emissão do token

No login, comparo a senha enviada com o hash usando `bcrypt.compare` (nunca comparo hash com `===`, porque o bcrypt precisa extrair o salt do hash guardado). Se bater, emito dois tokens: um **access token** curto, que vai em toda requisição, e um **refresh token** longo, que serve só para gerar um access novo sem pedir a senha de novo.

```ts
// src/auth/auth.service.ts
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcrypt";
import { UsersService } from "../users/users.service";

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly jwt: JwtService,
  ) {}

  async login(email: string, senha: string): Promise<Tokens> {
    const user = await this.users.findByEmail(email);

    // mensagem genérica de propósito: não revelo se foi
    // o e-mail que não existe ou a senha que está errada
    if (!user || !(await bcrypt.compare(senha, user.passwordHash))) {
      throw new UnauthorizedException("Credenciais inválidas.");
    }

    return this.emitirTokens(user.id, user.email);
  }

  private async emitirTokens(userId: string, email: string): Promise<Tokens> {
    const payload = { sub: userId, email };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(payload, {
        secret: process.env.JWT_ACCESS_SECRET,
        expiresIn: "15m",
      }),
      this.jwt.signAsync(payload, {
        secret: process.env.JWT_REFRESH_SECRET,
        expiresIn: "7d",
      }),
    ]);

    // guardo só o HASH do refresh token: se o banco vazar,
    // ninguém consegue usar os tokens guardados
    const refreshTokenHash = await bcrypt.hash(refreshToken, 10);
    await this.users.atualizarRefreshTokenHash(userId, refreshTokenHash);

    return { accessToken, refreshToken };
  }
}
```

Repare nas escolhas:

- **Segredos vêm de variável de ambiente**, nunca do código. `JWT_ACCESS_SECRET` e `JWT_REFRESH_SECRET` são valores longos e aleatórios, diferentes entre si e diferentes em cada ambiente.
- **O payload é mínimo**: `sub` (o id do usuário, convenção do JWT) e e-mail. Nada de senha, nada de dado sensível — o payload de um JWT é só base64, qualquer pessoa lê.
- **Access token vive 15 minutos.** Se vazar, a janela de uso é curta. Quem mantém a sessão viva é o refresh token.

O módulo registra o `JwtModule` sem segredo fixo, porque passo o segredo na hora de assinar (access e refresh usam segredos diferentes):

```ts
// src/auth/auth.module.ts
import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { UsersModule } from "../users/users.module";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtStrategy } from "./jwt.strategy";

@Module({
  imports: [UsersModule, PassportModule, JwtModule.register({})],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy],
  exports: [AuthService],
})
export class AuthModule {}
```

## 3. Validando o token: JwtStrategy e guard

Nas requisições seguintes, o cliente manda `Authorization: Bearer <accessToken>`. Quem confere assinatura e expiração é a strategy do Passport:

```ts
// src/auth/jwt.strategy.ts
import { Injectable } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";

export interface AuthenticatedUser {
  id: string;
  email: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false, // token vencido é token recusado
      secretOrKey: process.env.JWT_ACCESS_SECRET as string,
    });
  }

  // o retorno daqui vira o req.user da requisição
  validate(payload: { sub: string; email: string }): AuthenticatedUser {
    return { id: payload.sub, email: payload.email };
  }
}
```

O `validate` só roda depois que assinatura e expiração já foram conferidas. O que ele retorna é o que fica disponível nos controllers.

Para proteger as rotas, aplico o guard **globalmente** e marco explicitamente o que é público. Prefiro esse desenho porque o erro padrão vira "rota protegida demais" (que eu percebo no primeiro teste), e não "rota aberta que eu esqueci de proteger" (que ninguém percebe):

```ts
// src/auth/jwt-auth.guard.ts
import { ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthGuard } from "@nestjs/passport";
import { IS_PUBLIC_KEY } from "./public.decorator";

@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (isPublic) {
      return true;
    }
    return super.canActivate(context);
  }
}
```

```ts
// src/auth/public.decorator.ts
import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "isPublic";
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
```

E registro o guard como global no módulo principal, com o token `APP_GUARD`:

```ts
// trecho do src/app.module.ts
import { APP_GUARD } from "@nestjs/core";
import { JwtAuthGuard } from "./auth/jwt-auth.guard";

@Module({
  // ...imports
  providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }],
})
export class AppModule {}
```

## 4. Usando o usuário logado: @CurrentUser

Para não ficar pescando `req.user` em todo controller, crio um decorator próprio:

```ts
// src/auth/current-user.decorator.ts
import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import { AuthenticatedUser } from "./jwt.strategy";

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const request = ctx.switchToHttp().getRequest();
    return request.user as AuthenticatedUser;
  },
);
```

E o controller de autenticação junta tudo: login e refresh são públicos (é assim que a pessoa entra), o perfil usa o guard global e o `@CurrentUser`:

```ts
// src/auth/auth.controller.ts
import { Body, Controller, Get, Post } from "@nestjs/common";
import { AuthService, Tokens } from "./auth.service";
import { CurrentUser } from "./current-user.decorator";
import { AuthenticatedUser } from "./jwt.strategy";
import { Public } from "./public.decorator";

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post("login")
  login(
    @Body() dto: { email: string; senha: string },
  ): Promise<Tokens> {
    return this.auth.login(dto.email, dto.senha);
  }

  @Public()
  @Post("refresh")
  refresh(@Body() dto: { refreshToken: string }): Promise<Tokens> {
    return this.auth.refresh(dto.refreshToken);
  }

  @Get("perfil")
  perfil(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user;
  }
}
```

Num projeto real, esses DTOs seriam classes com `class-validator` e o `ValidationPipe` global conferindo formato de e-mail e tamanho de senha — autenticação sem validação de entrada é convite para dor de cabeça.

## 5. Refresh token com rotação

Quando o access token vence (15 minutos depois), o cliente chama `/auth/refresh`. Eu confiro a assinatura com o segredo de refresh, comparo o token com o hash guardado e **emito um par novo**, invalidando o refresh anterior. Isso é a rotação: cada refresh token só pode ser usado uma vez, então um token roubado e reutilizado denuncia o problema.

```ts
// continuação do AuthService
async refresh(refreshToken: string): Promise<Tokens> {
  let payload: { sub: string; email: string };
  try {
    payload = await this.jwt.verifyAsync(refreshToken, {
      secret: process.env.JWT_REFRESH_SECRET,
    });
  } catch {
    throw new UnauthorizedException("Refresh token inválido.");
  }

  const user = await this.users.findById(payload.sub);
  if (!user?.refreshTokenHash) {
    throw new UnauthorizedException("Sessão encerrada.");
  }

  const confere = await bcrypt.compare(
    refreshToken,
    user.refreshTokenHash,
  );
  if (!confere) {
    throw new UnauthorizedException("Refresh token inválido.");
  }

  // emitirTokens sobrescreve o hash guardado:
  // o refresh antigo deixa de valer neste instante
  return this.emitirTokens(user.id, user.email);
}

async logout(userId: string): Promise<void> {
  // apagar o hash mata a sessão: nenhum refresh funciona mais
  await this.users.atualizarRefreshTokenHash(userId, null);
}
```

Note que o logout de verdade acontece aqui: como o refresh depende do hash no banco, apagar o hash encerra a sessão. O access token já emitido continua válido até vencer — por isso ele é curto.

## Armadilhas de segurança que já vi (e já cometi)

- **Segredo fraco ou no código.** `"minha-chave-secreta"` commitado no Git é o mesmo que não ter segredo: qualquer pessoa assina token de qualquer usuário. Segredo longo, aleatório, em variável de ambiente, diferente por ambiente.
- **Payload com dado sensível.** JWT não é criptografado, é assinado. Senha, CPF e qualquer dado que você não colocaria num post-it não entram no payload.
- **Token sem expiração.** Access token eterno é uma chave-mestra que nunca troca. Sempre `expiresIn`, e `ignoreExpiration: false` na strategy.
- **Mensagem de erro que entrega o jogo.** "E-mail não cadastrado" versus "senha incorreta" permite descobrir quais e-mails têm conta. Uma mensagem genérica só: "Credenciais inválidas."
- **Guardar o refresh token em texto puro.** Se o banco vazar, vazam sessões utilizáveis. Guardo o hash, igual à senha.
- **Confundir autenticação com autorização.** O guard prova **quem** a pessoa é; saber se ela pode acessar **aquele** recurso é outra checagem, no service. Token válido não é passe livre.

## Conclusão

O desenho inteiro cabe numa frase: senha vira hash com bcrypt, login emite access curto e refresh longo com segredos separados, a strategy valida assinatura e expiração, o guard global protege tudo por padrão e `@Public()` abre só o necessário. Cada peça é simples; a segurança mora em não pular nenhuma.

E você, já pegou algum login "funcionando" que escondia um problema desses por baixo?
