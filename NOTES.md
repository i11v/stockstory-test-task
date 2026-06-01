# Notes

## Logs
- Files are big, some weigh 6.5MB (a couple of million tokens), so pushing a filing into an LLM is not an option
- We need to slice filings into chunks and analyze them separately
- High level architecture: thin runner + fat pipelines. Runner only read files and runs multiple pipelines in parallel. Pipelines get HTML string and return structured JSON. The purpose of the this approach is to make the pipeline code reusable: wrap in CLI, run in Lambda, import as a service.
- Back to HTML chunking. The first naive approach was to clean up filing HTML from nodes with no or low signal (script, tag, style attributes) but very soon I reached a point that it would be impossible to reliably maintain data lineage. When removing nodes with cheerio it returned modified HTML, serialized from its internal representation. 
- So I changed the approach: parse HTML into a DOM tree (with cheerio) transform it into a semantic tree preserving original nodes' offset range. 
- With the semantic tree we preserved each node's original offset range and were able to manipulate it: remove low signal nodes, group adjacent text nodes
- As a next step I want to classify each block against multiple metrics: usefulness and whether a block is standalone or supported a different block. We prompt an LLM with a block and its neighbors so the LLM can decide if the block is supporting another. We make LLM calls in parallel and to avoid API rate limit hits we use a global semaphore that limits the number of LLM calls. The limit is global accross all pipelines
- The classifier result is process by a deterministic reconciler that based on the classifier signal filters out or merges blocks (e.g., heading with table)
- Once we get cheweble size "packets" of high signal data we can finally extract facts from it using an LLM. The step is also called in parallel and capped by the same global limit
- Extracted facts are then consolidated by fact key, which includes fact type, metric, period but excludes value
- The implemented fact type taxonomy didn't scale well and I decided to migrate to a fuller system with multiple parts, each with their own attributes. The solution proposed by AI looked more correct but something felt wrong so I started reading about it. Of course it's been already solved by XBRL. Could be a natural next step to adopt it.

## Technologies
- Effect as TypeScript framework. Chose it because how well everything is typed (errors, dependencies), comes with AI packages, has great concurrency management
- Evalite to run evals locally. Used to iterate on and debug the classifier and extractor. Chose it because had experience in Matt Pocock's AI course

## Principles
- Original HTML is the source of truth for lineage
- The pipeline is optimized to reduce false negatives
