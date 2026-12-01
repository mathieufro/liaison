// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The fixture's one app page: calls its route and shows the answer, so the gate can
// check that `openPage` opens the page and the page reaches its own route only.
declare const liaisonPage: { call: (route: string, body?: unknown) => Promise<unknown> }

const out = document.createElement("p")
out.setAttribute("data-testid", "parity-fixture-page")
out.textContent = "Calling the page route..."
document.body.appendChild(out)
liaisonPage
  .call("ping", {})
  .then((answer) => {
    out.textContent = JSON.stringify(answer)
  })
  .catch((err: Error) => {
    out.textContent = `error: ${err.message}`
  })
