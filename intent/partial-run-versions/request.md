# What the owner asked for (ATT-087)

From an outside review of attest 0.6.0, checked and reproduced, then put on the owner's backlog.

Title:

> A partial test run never approves a test that did not run

Description:

> After an attest upgrade, running one test of a file again stamps the whole file with the new version, so the other tests in it count again without running. pytest, Swift Testing and Gradle all use this merge.

> The version note (.receipts/attest-versions.json) also sits outside the signed record, so editing or deleting it makes old proof count even with a receipt key.

Acceptance criteria:

> After an upgrade, running only test A leaves test B NOT RUN, for pytest, Swift Testing and Gradle.

> With a receipt key, an edited or deleted version note never turns NOT RUN into a pass.

> Receipts that 0.6.0 wrote still read as they do today.

> attest join keeps the version of each test.

> Each decisive branch has a break-it case.

The owner said: "Yes, start ATT-087".
