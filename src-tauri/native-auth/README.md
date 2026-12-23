# SpaceGlance native authentication bridge

Run with full Xcode and the pinned SwiftPM graph.

~~~sh
./src-tauri/native-auth/build.sh /absolute/output/directory
~~~

The build emits libSpaceGlanceAuth.dylib and SDK resource bundles. To reuse a SwiftPM workspace and its cache, set SPACEGLANCE_AUTH_SCRATCH_DIR to that absolute directory. The default build uses a temporary directory. The executable's Frameworks path must resolve @rpath/libSpaceGlanceAuth.dylib. Copy the SDK bundles into the app's resources before signing.

The host app supplies the Firebase client configuration in its resources, registers the Google callback scheme, and signs the required Keychain and Sign in with Apple capabilities. The bridge validates the app and project configuration before configuring Firebase.

~~~c
void sg_auth_request(const char *action, void (*callback)(const char *json));
void sg_auth_open_url(const char *url);
int32_t sg_auth_allowed(void);
~~~

Requests complete once on the main queue. Copy the JSON before returning from the callback. The ABI accepts restore, google, apple, signOut, delete, and status. Call restore during startup. Query status to refresh the presentation, including Remote Config and session changes. Check sg_auth_allowed directly at each restricted native entry point. The host owns dismissal of messages and cancellation or cleanup of already-running file work after access closes.

The host confirms account deletion before sending delete. A deletionPending response can be retried with delete even when signedIn is false. The bridge stores the deletion stage for the Firebase UID and requests a fresh provider credential when needed. Each service acknowledges its own deletion stage.
