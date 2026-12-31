# Cutting a person out

A founder presses a button in Benevox. An agent calls `cut_out_person` during its own run and, if the tools are missing, the founder gets the download question. A press on the page is required for `person.install`. The service never receives an image, a recording or a path on this computer. The project keeps the new file's facts and the name it has in the project folder.

The clip download contains ONNX Runtime and [Longpipe XL](https://huggingface.co/Longpipe/longpipe). A photograph also needs [BiRefNet portrait](https://huggingface.co/onnx-community/BiRefNet-portrait-ONNX). The lists name the same photograph file on every platform. `packaging/person-tools/sources.ts` pins both model commits and all five SHA-256 values. The archive includes licences and source addresses. The first Windows x64 build produced 80,606,073 bytes for the archive, 125,042,041 installed, and a separate 489,666,272 byte model. The link gives the actual sizes from the signed offer. The installer checks the channel, platform, free room, sizes and digests before making either version available.

An isolated utility process runs each job. It tries DirectML on Windows and WebGPU on x64 Linux, then the processor. A failed runtime call can retry on the processor. A driver that ends the process gets one new process on the processor. The app can stop the job during a native call. The original keeps its sound. The result is a silent VP9 WebM with alpha or a PNG.

The agent may pass a project file fingerprint, the project's file id, or a full path to its own input. Its result has the project-relative path, project file id and fingerprint. The `person` event uses `file` for the whole local file, which includes the local id. For a founder's own cut, the page adds the project entry and there is no `fileId` yet. Workbench keeps the private bytes with the project in either case. Copies share the result. The final project deletion releases the bytes. Removing the tools under Settings leaves every cut-out in place.

## Windows trial on 30 December 2026

The trial used three frames extracted as PNG and ten speech excerpts. Each clip has 26 consecutive frames at 25 fps, 854 by 480. The sources include glasses, microphones, a held book, loose hair, head turns and dark and bright backgrounds. Each excerpt starts at the time below. The stills are from clips 2, 5 and 9 at 0.5 seconds after each start. The footage is a repeatable check of the models. The founder's own camera and photograph still need their own walk.

All ten originals are by Manuel Schneider, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), for the 2014 European Parliament video project on Wikimedia Commons. The local copies were trimmed, stripped of sound and converted to test the mask. No footage, derived picture or model is checked into this repository.

| Clip | Original | Start in seconds |
| --- | --- | --- |
| 1 | [Catherine Bearder](https://commons.wikimedia.org/wiki/File:Bearder,_Catherine_(en).webm) | 11.750 |
| 2 | [Minodora Cliveti](https://commons.wikimedia.org/wiki/File:Cliveti,_Minodora_(en).webm) | 13.125 |
| 3 | [Christian Engström](https://commons.wikimedia.org/wiki/File:Engstr%C3%B6m,_Christian_(en).webm) | 27.625 |
| 4 | [Eider Gardiazábal Rubial](https://commons.wikimedia.org/wiki/File:Gardiaz%C3%A1bal_Rubial,_Eider_(en).webm) | 27.000 |
| 5 | [Małgorzata Handzlik](https://commons.wikimedia.org/wiki/File:Handzlik,_Ma%C5%82gorzata_(en).webm) | 7.125 |
| 6 | [Satu Hassi](https://commons.wikimedia.org/wiki/File:Hassi,_Satu_(en).webm) | 33.875 |
| 7 | [Liisa Jaakonsaari](https://commons.wikimedia.org/wiki/File:Jaakonsaari,_Liisa_(en).webm) | 19.250 |
| 8 | [Mairead McGuinness](https://commons.wikimedia.org/wiki/File:McGuinness,_Mairead_(en).webm) | 25.250 |
| 9 | [Roberta Metsola](https://commons.wikimedia.org/wiki/File:Metsola,_Roberta_(en).webm) | 15.250 |
| 10 | [Angelika Niebler](https://commons.wikimedia.org/wiki/File:Niebler,_Angelika_(en).webm) | 16.250 |

Each face was checked in a fixed rectangle inside its cheeks and forehead. The first measurement found no hole in those rectangles, and soft alpha values in every clip around the hair. It also found changes as large as 115 of 255 in the background near a moving edge. The engine now compares local source colours after enlarging the matte. Where those colours stayed still it limits the change, leaving moving edges free. A new picture after a cut starts without this history.

The first WebM still had two isolated changes above the threshold after decoding, although neither was present in the matte before the encoder. Keeping VP9 quality 16 and setting its search to `-cpu-used 0` removed them. The repeat measured the finished WebMs and PNGs, including frames from the beginning and end of each cut.

| Check | Result |
| --- | --- |
| Face boxes in 260 clip frames and three PNGs | The least opaque pixel was 248 of 255. No hole reached the 128 threshold. |
| Where source pixels stayed still | No change of opacity over 0.1. A patch qualified when each of the 75 RGB values in a five by five square stayed within two of 255 of its previous value. |
| Soft edges above the face | Every frame and still included all ten measured steps between 5% and 95% opacity. |
| Elapsed time in a shared Windows session | 12.9 to 29.3 seconds per excerpt, 25.8 to 121.8 seconds per photograph. These include starting the models. |

The desktop trial used its own profile, the signed downloads and the second clip and its photograph. A press on the page installed both downloads. Both cut-outs could be opened and stayed after removing the tools. Deleting the project removed the private copies. The request monitor saw no outbound transfer. These sources cover the numerical checks above. A walk with the founder's own footage remains separate.

## Linux CPU check

The signed-tools test in the Linux container exercised a local clip and photograph. Retaining large temporary buffers in the CPU allocation arena stopped the portrait worker during the first trial. The photograph path now disables the CPU arena and the memory pattern for that model. The same test completed in 132 seconds and checked that removing the models left the cut-outs in place. The clip model keeps its original allocation policy.

## Repeating it

Run `pnpm person-tools` and `pnpm video-tools` on the test computer. A dev copy offers locally signed versions through its fixture host. A packaged release gets a manifest signed under that channel's own key. New assets require a new version in `packaging/person-tools/version.json`. The release workflow checks all four lists and their referenced files before publishing the version.

For the numerical trial, place the ten excerpts in table order in `artifacts/person-sources`, named `clip-0.webm` through `clip-9.webm`, with `photo-1.png`, `photo-4.png` and `photo-8.png`. Run `node packages/video-engine/measure/person.ts artifacts/person-sources`. It uses the two local builds, measures the files after decoding and removes its temporary outputs. The face rectangles belong to these particular excerpts.

Use `WORKBENCH_PERSON_CLIP` and `WORKBENCH_PERSON_PHOTO` to name local licensed test files. After `pnpm build`, run `pnpm exec playwright test --project=e2e --workers=1 person.spec.ts`. This trial watches network requests, uses a disposable profile and tests removal of the models separately from removal of the finished cut-outs. The unit tests in `tests/contracts/{person-tools,person-cutting,cut-out}.test.ts` need no models or footage.
