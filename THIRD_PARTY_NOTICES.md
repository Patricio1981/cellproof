# Third-Party Notices

CellProof's own code, the 4 clean-room benchmark workbooks authored during the buildathon
(`b2b-print-quote-hero.xlsx`, `tiered-sales-commission.xlsx`, `freight-zone-weight-tariff.xlsx`,
`loan-amortization-schedule.xlsx`) and all documentation are released under the [MIT License](LICENSE).

The benchmark cohort also redistributes **6 unmodified third-party workbooks** in
[`benchmarks/workbooks/`](benchmarks/workbooks/). Their provenance (upstream URL, license, attribution and
SHA-256) is the audited source of truth in [`benchmarks/manifest.json`](benchmarks/manifest.json) and is
re-verified by `benchmarks/tests/manifest.test.ts`. The table below mirrors that manifest.

Each upstream project's own `LICENSE` file (linked below) carries its exact copyright line; this notice does
not restate copyright holders that are not recorded in this repository. Software dependencies installed via
`pnpm` / `pip` are not redistributed in this repository and keep their own license files in their packages.

## Redistributed workbooks

### IronCalc

- Upstream repository: <https://github.com/ironcalc/IronCalc>
- License: **Apache-2.0 OR MIT (dual-licensed; you may use either)**

| File in `benchmarks/workbooks/` | Upstream source | SHA-256 |
|---|---|---|
| `ironcalc_invoice.xlsx` | [xlsx/tests/templates/invoice.xlsx](https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/templates/invoice.xlsx) | `1b98e69f3481a56534cbefd089a8bb7f933d1fd19e8aebd77a0f5c4376e8e0df` |
| `ironcalc_travel_expenses.xlsx` | [xlsx/tests/templates/travel_expenses_tracker.xlsx](https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/templates/travel_expenses_tracker.xlsx) | `45309189e60959d2ff788c0071da3af28c3ecc92c07e41bdde2f22f3c588e295` |
| `ironcalc_weekly_timesheet.xlsx` | [xlsx/tests/templates/weekly_timesheet.xlsx](https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/templates/weekly_timesheet.xlsx) | `b81160fb0edf01a17cf388bd66f8dbdeecbfe511337e46880cd3b39e629a2ee0` |
| `ironcalc_gantt_project_tracker.xlsx` | [xlsx/tests/templates/gantt_project_tracker.xlsx](https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/templates/gantt_project_tracker.xlsx) | `7ef5929fe212ed4ce2140422703462626d3a2f709cad6ba399d7997ef877e1ab` |

### run-easel (Easel)

- Upstream repository: <https://github.com/just-every/run-easel>
- License: **MIT**

| File in `benchmarks/workbooks/` | Upstream source | SHA-256 |
|---|---|---|
| `easel_fy27_budget.xlsx` | [fixtures/fy27-budget.xlsx](https://raw.githubusercontent.com/just-every/run-easel/main/fixtures/fy27-budget.xlsx) | `750d9f4a63e8ce86e4b4a317abb2463f91ee3a5c651a2df11e01793f442fbece` |

### ClosedXML

- Upstream repository: <https://github.com/ClosedXML/ClosedXML>
- License: **MIT**

| File in `benchmarks/workbooks/` | Upstream source | SHA-256 |
|---|---|---|
| `closedxml_using_tables.xlsx` | [ClosedXML.Tests/Resource/Examples/Tables/UsingTables.xlsx](https://raw.githubusercontent.com/ClosedXML/ClosedXML/develop/ClosedXML.Tests/Resource/Examples/Tables/UsingTables.xlsx) | `adcf40d7ea5b7fafd4917855805883c2a32d8db1636be074582b5cf21ea51574` |

All six files are redistributed byte-for-byte as published upstream (no modifications). The IronCalc
workbooks are dual-licensed `Apache-2.0 OR MIT`; both license texts are reproduced below.

### Audited substitutes kept in the same folder (not part of the benchmark cohort)

The static pre-audit replaced two unit-test grids with the cohort workbooks above (see
[`benchmarks/README.md`](benchmarks/README.md)); the replaced files and one spare are kept, unmodified, in
`benchmarks/workbooks/`. Their URLs and hashes are recorded in
[`benchmarks/scripts/fetch-external-workbooks.mjs`](benchmarks/scripts/fetch-external-workbooks.mjs) and
`benchmarks/workbooks/_fetch-report.json`; each is covered by its upstream project's license.

| File | Upstream source | License (upstream project) | SHA-256 |
|---|---|---|---|
| `ironcalc_pmt_suite.xlsx` | [IronCalc — xlsx/tests/calc_tests/FINANCIAL/PMT.xlsx](https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/calc_tests/FINANCIAL/PMT.xlsx) | Apache-2.0 OR MIT | `602904b17011854d7c214a1764ea6ef13cb3ba7c471cdb1d8b1a7867d2438e16` |
| `closedxml_formulas_eval.xlsx` | [ClosedXML — ClosedXML.Tests/Resource/Examples/Misc/FormulasWithEvaluation.xlsx](https://raw.githubusercontent.com/ClosedXML/ClosedXML/develop/ClosedXML.Tests/Resource/Examples/Misc/FormulasWithEvaluation.xlsx) | MIT | `31fb8a5f509298604fe3549b98e1ed6d75a57d5e867b752e3e61ff57a7baef88` |
| `apache_poi_multisheet_refs.xlsx` | [Apache POI — test-data/spreadsheet/55906-MultiSheetRefs.xlsx](https://raw.githubusercontent.com/apache/poi/trunk/test-data/spreadsheet/55906-MultiSheetRefs.xlsx) | Apache-2.0 | `7a5cb4687ad8835a83fee98bf451b400b8ec7c2ae7fa88793930cab648c6e362` |

## MIT License

Applies to: the run-easel and ClosedXML workbooks, and (at the recipient's option) the IronCalc workbooks.
`<year>` and `<copyright holders>` are those stated in each upstream project's `LICENSE` file.

```text
MIT License

Copyright (c) <year> <copyright holders>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Apache License 2.0

Applies to: the IronCalc workbooks (at the recipient's option; dual-licensed `Apache-2.0 OR MIT`) and the Apache POI spare file.

```text


                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```
