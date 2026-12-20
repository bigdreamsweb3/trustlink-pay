import type { NextRequest, NextResponse } from "next/server";
import type { getWork } from "../../../../store";
/** Narrow request ports; the route composition owns their real implementations. */
export interface Dependencies {
  NextResponse: typeof NextResponse;
  getWork: typeof getWork;
}
