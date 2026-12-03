/** 路由模块共用的依赖:服务上下文 + 进程内的几个有状态对象(由 createApiServer 建好传进来) */
import type { BackgroundJobs } from "../background_jobs.ts";
import type { CodeBuddyConnects } from "../codebuddy_connect.ts";
import type { ServiceContext } from "../service.ts";
import type { UpdateRunner } from "../update_apply.ts";
import type { WorkBuddyHandoffs } from "../workbuddy_handoff.ts";

export interface RouteDeps {
  ctx: ServiceContext;
  jobs: BackgroundJobs;
  updates: UpdateRunner;
  workBuddyHandoffs: WorkBuddyHandoffs;
  codeBuddyConnects: CodeBuddyConnects;
}
