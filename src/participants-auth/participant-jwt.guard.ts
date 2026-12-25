import { Injectable } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";

@Injectable()
export class ParticipantJwtGuard extends AuthGuard("participants-jwt") {}
