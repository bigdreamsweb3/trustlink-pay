import { NextResponse } from "next/server";
import { getWork } from "../../../../store";
import type { Dependencies } from "./dependencies";
export const dependencies: Dependencies = { NextResponse, getWork };
