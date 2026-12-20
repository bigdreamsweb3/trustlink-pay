export const runtime = "nodejs";
import { leaseForNode } from "../../../../../../lib/store";
import { NextResponse } from "next/server";
import { requireService } from "../../../../../../lib/auth";
import { POST as POSTComponent } from "../../../../../../lib/http/api/internal/node/work/POST";
export function POST(request: Parameters<typeof POSTComponent>[1]) { return POSTComponent({ NextResponse, leaseForNode, requireService }, request); }
