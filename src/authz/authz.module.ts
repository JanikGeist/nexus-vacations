import { Module } from "@nestjs/common";
import { ForwardedIdentityGuard } from "./forwarded-identity.guard";

@Module({
  providers: [ForwardedIdentityGuard],
  exports: [ForwardedIdentityGuard],
})
export class AuthzModule {}
