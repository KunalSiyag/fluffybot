// Every program's first import: a module may read a setting while it loads.
import { renameLegacyEnv } from "../shared/brand.ts";

renameLegacyEnv(process.env);
