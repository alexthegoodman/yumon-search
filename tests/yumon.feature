Feature: Yumon chat on the server
  The crawler server also hosts Yumon: yumon-shinebird-maxfly quantized to int8 by Hyperfield
  (models/yumon-shinebird-maxfly-int8, `npm run link:yumon`), run on Hyperfield's WebGPU backend
  through Dawn (npm `webgpu`) in Node. Clients chat over HTTP, so no weights reach the browser.
  reference.json holds the Burn f32 logits and greedy replies the checkpoint was exported with.

  Rule: The quantized weights behave like the f32 ones

    Scenario: int8 logits on Dawn stay close to the Burn f32 export
      Given the int8 checkpoint loaded in-process on Dawn
      When each reference case with logits is run teacher-forced
      Then the largest logit error is under 0.5 and argmax agrees with f32 on at least 95% of positions

  Rule: Chat over the server's HTTP API

    Background:
      Given the server is started with Yumon on its WebGPU backend
      And GET /api/yumon reports ready, int8 on webgpu, with a Dawn adapter

    Scenario: Greedy replies match the f32 export's greedy replies
      When each reference prompt is sent with temperature 0
      Then every reply equals the reference greedy text

    Scenario: A streamed reply grows and ends with the full reply
      When a message is posted to /api/yumon/chat/stream
      Then text events arrive, each extending the last
      And the done event carries the same text and the token timing

    Scenario: Earlier turns go into the prompt
      When a message is sent with two earlier turns
      Then the reply says both memories were used

    Scenario: Concurrent requests take turns and seeds are reproducible
      When three requests with the same seed are sent at once
      Then all three succeed with the same reply
      And the served count goes up by three

    Scenario: Malformed requests are refused
      When a request has no message, a bad temperature, or malformed memories
      Then each gets HTTP 400 with an error message
