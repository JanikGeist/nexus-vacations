import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import {
  ProblemDetailsFilter,
  problemValidationExceptionFactory,
} from "@janikgeist/nexus-http";

/**
 * Everything main.ts sets up on the app besides listening, so the e2e tests
 * run against the same pipeline as production.
 */
export function configureApp(app: INestApplication): void {
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      exceptionFactory: problemValidationExceptionFactory,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle("nexus-vacations API")
    .setDescription(
      "Collaborative vacation planning — propose locations, vote, lock in a decision. Membership is sourced entirely from nexus-sharing.",
    )
    .setVersion("1.0")
    .addServer("/api/vacations")
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup("docs", app, document, {
    jsonDocumentUrl: "openapi.json",
  });
}
