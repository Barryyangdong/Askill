import { Navigate, useLocation } from "react-router-dom";
import { rememberedSector } from "./SectorDetail";

/**
 * 产业链入口：不再先给一面板块卡片墙，直接落到上次看的板块（没看过就是名单第一个）。
 * 板块列表在板块页左侧常驻，切换不用退回来。原来的查询参数照带（如 ?view=overseas）。
 */
export function Sectors() {
  const { search, hash } = useLocation();
  return <Navigate replace to={`/sectors/${rememberedSector()}${search}${hash}`} />;
}
