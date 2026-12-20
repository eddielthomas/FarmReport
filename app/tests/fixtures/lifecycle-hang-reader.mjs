// Stands in for crop_reader.py in the lifecycle test: takes the job, says it started
// (its pid, in the file named by LIFECYCLE_READER_MARK), then never finishes.
import { writeFileSync } from 'node:fs';

for await (const chunk of process.stdin) void chunk;   // the job
writeFileSync(process.env.LIFECYCLE_READER_MARK, String(process.pid));
setInterval(() => {}, 1000);
