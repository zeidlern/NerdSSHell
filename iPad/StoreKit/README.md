# StoreKit access

## Store and preview separation

| Scheme | Catalog and authority |
| --- | --- |
| NerdSSHell | Unrestricted Debug and Release. No in-app purchases, store listener or trial. |
| NerdSSHell Store Preview | Simulator-only. Requires the local marker, exact app identity and a verified Xcode app transaction. Only the fixture products below can unlock access. |
| NerdSSHell App Store | Dedicated AppStore configuration. Requires a verified app transaction for `app.nerdsshell.ipad` in Apple's sandbox or production. Each verified non-consumable must match that exact environment, bundle and catalog. Local Xcode transactions are rejected. |

The proposed Store IDs are `app.nerdsshell.ipad.trial14` and `app.nerdsshell.ipad.full`. They are baked into that configuration only. The first is a zero-price non-consumable named 14-day Trial. The second is a one-time Full Unlock. Actual availability, price and terms require approved Store records. StoreKit provides the displayed price. Both products, the zero trial price and a positive unlock price must verify before the offer enables purchases. A change to the displayed price requires a fresh decision. See [Apple’s non-subscription trial rules](https://developer.apple.com/app-store/review/guidelines/#in-app-purchase).

Windows share one entitlement state. A purchase requires an explicit button press. Entering the app, opening the offer or dismissing it cannot start the trial. Restoring eligible purchases preserves the verified original start date. At expiry, a user can keep working in an existing session, finish a confirmed file transfer, and scroll, select or copy existing notes. New Pro actions require renewed entitlement. An unverified transaction leaves the free workflow available. A revoked purchase cannot be used to restart its trial. The app uses the device clock and does not operate a billing service. Confirm clock changes, delays and offline behavior on a real sandbox account before distribution.

## Local catalog

The simulator preview uses a local [Xcode StoreKit configuration](https://developer.apple.com/documentation/xcode/setting-up-storekit-testing-in-xcode). Both IDs are test fixtures. No App Store Connect products or accounts are needed.

| Non-consumable | US fixture price | Product ID |
| --- | ---: | --- |
| 14-day Trial | $0.00 | `app.nerdsshell.ipad.preview.trial14` |
| Full Unlock | $9.99 | `app.nerdsshell.ipad.preview.full` |

## Run locally

Use a disposable iPad simulator and the **NerdSSHell Store Preview** scheme with `NERD_STORE_PREVIEW` in Swift Active Compilation Conditions. Select `NerdSSHell.storekit` under the Run action's StoreKit Configuration and set the Run environment variable `NERD_STORE_PREVIEW=1`. The offer requires a verified app transaction for this bundle in [the Xcode environment](https://developer.apple.com/documentation/storekit/appstore/environment/xcode). If local verification fails, access stays free. Check the scheme and retry. Do not sign in or switch to a live store.

Only test bundles include the local configuration. Every application bundle excludes it. Preview transactions are local. Once authorized and provisioned, a signed Store build can interact with Apple and must be tested separately.

## Workspace access button

The ordinary build includes all features. **Full access** opens the explanation at the top of Settings.

The Store build and the simulator preview show **Get Pro** until a verified purchase unlocks access. A trial shows the remaining time rounded up to days, hours or minutes. The last partial minute shows **<1m**. The button opens the offer with the exact deadline. Full Unlock shows **Pro**. Narrow windows use a shorter label or symbol, with the full description available to VoiceOver. The button never starts a purchase on its own.

## Check the offer

1. Start with no transactions. Verify that opening the offer and cancelling it both leave one SSH session, SSH keys, host verification and persistent-session reattachment available without starting a trial.
2. Check that the offer shows the localized one-time price before the trial button can be used. Confirm the free trial. Multiple terminals, split panes, SFTP and Scratchpad should become available.
3. Relaunch and choose Restore Purchases. The deadline should remain 336 hours after the [original trial purchase](https://developer.apple.com/documentation/storekit/transaction/originalpurchasedate). There is no renewal or automatic charge.
4. Use Xcode’s transaction manager to exercise the full unlock and refund. Refunding Full Unlock leaves any remaining trial time intact. Losing Pro access must preserve existing sessions, transfers and notes. Test new actions separately.
5. Run `NerdSSHellTests/StoreTests` serially. The [StoreKit test session](https://developer.apple.com/documentation/storekittest/sktestsession) uses the bundled local fixture, skips if there are prior transactions, and deletes only transactions it creates. The policy tests check the exact expiry boundary without changing the system clock. The offer test injects cancellation results and completes both purchases through the app’s purchase method with local StoreKit dialogs disabled. It checks restoration and the response to a refund. Check the system confirmation sheet manually in the local preview.
6. Run `NerdSSHellUITests/StorePreviewUITests` serially on a disposable simulator with no saved connections or existing StoreKit transactions. The test first launches with the preview disabled so Xcode can register the application. It then installs the fixture through `SKTestSession` and relaunches with the preview enabled. It checks the offer and toolbar, simulates both purchases directly in the test session, and deletes only the two transactions it creates. Look in the test result for the `Store-01-Offer`, `Store-02-Trial` and `Store-03-Pro` screenshots. This UI test never taps purchase or restore.

## Scope

Local preview acceptance comes from verified Xcode non-consumable transactions. Only the Restore Purchases button initiates [StoreKit synchronization](https://developer.apple.com/documentation/storekit/appstore/sync()). The preview uses the simulator clock for elapsed time and cannot establish resistance to clock manipulation. It provides no device, sandbox, production or App Review acceptance. Review the [non-subscription trial requirements in guideline 3.1.1](https://developer.apple.com/app-store/review/guidelines/#in-app-purchase) before considering distribution.


## Check the Store compilation path

On a fresh, disposable simulator, a testable AppStore build can check the production catalog policy, failure to verify local purchases, and preservation of the free controls. This test command uses the standard scheme so it can include both unit and UI test bundles. The configuration override selects the AppStore code. The archive scheme stays independent. Use the variables from the [build guide](../README.md#build-from-a-clean-checkout).

```sh
xcodebuild -project "$PROJECT" -scheme NerdSSHell -configuration AppStore \
  -destination "$DEST" -derivedDataPath "$DD" -onlyUsePackageVersionsFromResolvedFile \
  ENABLE_TESTABILITY=YES -parallel-testing-enabled NO \
  -only-testing:NerdSSHellTests/StoreTests -only-testing:NerdSSHellTests/FilesTests \
  -only-testing:NerdSSHellTests/WorkspaceLocalTests -only-testing:NerdSSHellUITests/WorkspaceUITests \
  -resultBundlePath "$RUN/app-store-policy.xcresult" test
```

A local StoreKit transaction in this run must leave Pro locked. Run the Xcode preview separately for positive unlock tests. Verify the approved products and system confirmation sheet in the real Apple sandbox before release.
