#import <AuthenticationServices/AuthenticationServices.h>
#import <CommonCrypto/CommonDigest.h>
#import <Security/Security.h>
#import <fcntl.h>
#import <unistd.h>

#import "Preflight.h"
#import "SDKSurface.h"

static int reportFD = STDOUT_FILENO;

static void Finish(NSString *status, int code) __attribute__((noreturn));
static void Finish(NSString *status, int code) {
    dprintf(reportFD, "%s\n", status.UTF8String);
    exit(code);
}

// Keep only fixed status messages on the invoking terminal, including during SDK errors.
static void MuteSDKTerminalOutput(void) {
    reportFD = dup(STDOUT_FILENO);
    int sink = open("/dev/null", O_WRONLY);
    if (sink < 0 || reportFD < 0 ||
        dup2(sink, STDOUT_FILENO) < 0 || dup2(sink, STDERR_FILENO) < 0) {
        Finish(@"BLOCKED report_output_unavailable", 1);
    }
    close(sink);
    fcntl(reportFD, F_SETFD, FD_CLOEXEC);
}

static NSString *Hex(const unsigned char *bytes, NSUInteger length) {
    NSMutableString *hex = [NSMutableString stringWithCapacity:length * 2];
    for (NSUInteger index = 0; index < length; index++) {
        [hex appendFormat:@"%02x", bytes[index]];
    }
    return hex;
}

static BOOL OwnsSession(id created, id current) {
    return created != nil && created == current;
}

@interface LoginProbe : NSObject <NSApplicationDelegate, ASAuthorizationControllerDelegate,
                                  ASAuthorizationControllerPresentationContextProviding, NSWindowDelegate>
@property (nonatomic) BOOL google;
@property (nonatomic) BOOL waitingForGoogle;
@property (nonatomic) BOOL waitingForFirebase;
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) FIRAuth *auth;
@property (nonatomic, strong) FIRUser *createdFirebaseUser;
@property (nonatomic, strong) id<NSObject> authListener;
@property (nonatomic, strong) GIDSignIn *googleSignIn;
@property (nonatomic, strong) GIDGoogleUser *createdGoogleUser;
@property (nonatomic, copy) NSString *googleScheme;
@property (nonatomic, strong) ASAuthorizationController *appleController;
@property (nonatomic, copy) NSString *appleNonce;
@end

@implementation LoginProbe

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    (void)notification;
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 330, 120)
                                               styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable
                                                 backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"SpaceGlance Sign-In Probe";
    self.window.delegate = self;
    NSButton *button = [NSButton buttonWithTitle:self.google ? @"Continue with Google" : @"Continue with Apple"
                                         target:self action:@selector(beginSignIn:)];
    button.frame = NSMakeRect(45, 45, 240, 30);
    [self.window.contentView addSubview:button];
    [self.window center];
    [self.window makeKeyAndOrderFront:nil];
}

- (BOOL)windowShouldClose:(NSWindow *)sender {
    (void)sender;
    return !self.waitingForGoogle && !self.waitingForFirebase;
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    (void)sender;
    return self.waitingForGoogle || self.waitingForFirebase ? NSTerminateCancel : NSTerminateNow;
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    (void)sender;
    Finish(@"CANCEL window_closed", 3);
}

- (void)beginSignIn:(NSButton *)sender {
    sender.enabled = NO;
    NSString *blocker = CheckPreflight(NSBundle.mainBundle, self.google);
    if (blocker) Finish([@"BLOCKED " stringByAppendingString:blocker], 1);
    NSString *path = [NSBundle.mainBundle pathForResource:@"GoogleService-Info" ofType:@"plist"];
    MuteSDKTerminalOutput();

    FIROptions *options = [[FIROptions alloc] initWithContentsOfFile:path];
    if (!options) Finish(@"BLOCKED firebase_options_unavailable", 1);
    NSString *name = NewFirebaseProbeAppName(self.google);
    [FIRApp configureWithName:name options:options];
    FIRApp *firebase = [FIRApp appNamed:name];
    if (!firebase) Finish(@"FAIL firebase_initialization", 1);
    self.auth = [FIRAuth authWithApp:firebase];
    if (!self.auth) Finish(@"FAIL firebase_auth_unavailable", 1);

    // Wait for the initial SDK session state. Never replace a Firebase test session.
    __weak LoginProbe *weakProbe = self;
    self.authListener = [self.auth addAuthStateDidChangeListener:^(FIRAuth *auth, NSObject *user) {
        LoginProbe *probe = weakProbe;
        if (!probe.authListener) return;
        [auth removeAuthStateDidChangeListener:probe.authListener];
        probe.authListener = nil;
        if (user || auth.userAccessGroup) Finish(@"BLOCKED existing_firebase_session", 1);
        if (probe.google) {
            [probe startGoogleWithConfigPath:path];
        } else {
            [probe startApple];
        }
    }];
}

- (void)startGoogleWithConfigPath:(NSString *)path {
    if (!CanUseChromeForGoogleSignIn()) Finish(@"BLOCKED chrome_default_auth_handler_required", 1);
    NSDictionary *config = [NSDictionary dictionaryWithContentsOfFile:path];
    self.googleScheme = StringValue(config[@"REVERSED_CLIENT_ID"]);
    self.googleSignIn = GIDSignIn.sharedInstance;
    self.googleSignIn.configuration = [[GIDConfiguration alloc] initWithClientID:StringValue(config[@"CLIENT_ID"])];
    self.waitingForGoogle = YES;
    [self.googleSignIn signInWithPresentingWindow:self.window completion:^(GIDSignInResult *result, NSError *error) {
        self.waitingForGoogle = NO;
        if (error) {
            if ([error.domain isEqualToString:kGIDSignInErrorDomain]) {
                if (error.code == -5) Finish(@"CANCEL google", 3);
                if (error.code == -2) Finish(@"FAIL google_keychain_unavailable", 1);
            }
            Finish(@"FAIL google_provider", 1);
        }
        self.createdGoogleUser = result.user;
        NSString *idToken = result.user.idToken.tokenString;
        NSString *accessToken = result.user.accessToken.tokenString;
        if (!idToken.length || !accessToken.length) {
            [self finishAttempt:@"FAIL google_credential_missing" code:1];
            return;
        }
        [self signInWithCredential:[FIRGoogleAuthProvider credentialWithIDToken:idToken accessToken:accessToken]];
    }];
}

- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
    (void)application;
    if (!self.waitingForGoogle) return;
    for (NSURL *url in urls) {
        if ([self.googleScheme isEqualToString:url.scheme] && [self.googleSignIn handleURL:url]) return;
    }
}

- (void)startApple {
    unsigned char random[32];
    if (SecRandomCopyBytes(kSecRandomDefault, sizeof(random), random) != errSecSuccess) {
        Finish(@"FAIL apple_nonce_unavailable", 1);
    }
    self.appleNonce = Hex(random, sizeof(random));
    NSData *raw = [self.appleNonce dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(raw.bytes, (CC_LONG)raw.length, digest);

    ASAuthorizationAppleIDRequest *request = [[ASAuthorizationAppleIDProvider new] createRequest];
    request.nonce = Hex(digest, sizeof(digest));
    self.appleController = [[ASAuthorizationController alloc] initWithAuthorizationRequests:@[request]];
    self.appleController.delegate = self;
    self.appleController.presentationContextProvider = self;
    [self.appleController performRequests];
}

- (ASPresentationAnchor)presentationAnchorForAuthorizationController:(ASAuthorizationController *)controller {
    (void)controller;
    return self.window;
}

- (void)authorizationController:(ASAuthorizationController *)controller
   didCompleteWithAuthorization:(ASAuthorization *)authorization {
    if (controller != self.appleController || !self.appleNonce) return;
    NSString *nonce = self.appleNonce;
    self.appleNonce = nil;
    if (![authorization.credential isKindOfClass:ASAuthorizationAppleIDCredential.class]) {
        Finish(@"FAIL apple_credential_missing", 1);
    }
    ASAuthorizationAppleIDCredential *credential = (ASAuthorizationAppleIDCredential *)authorization.credential;
    NSData *identityToken = credential.identityToken;
    NSString *token = identityToken ? [[NSString alloc] initWithData:identityToken encoding:NSUTF8StringEncoding] : nil;
    if (!token.length) Finish(@"FAIL apple_credential_missing", 1);
    [self signInWithCredential:[FIROAuthProvider appleCredentialWithIDToken:token rawNonce:nonce fullName:nil]];
}

- (void)authorizationController:(ASAuthorizationController *)controller didCompleteWithError:(NSError *)error {
    if (controller != self.appleController || !self.appleNonce) return;
    self.appleNonce = nil;
    if ([error.domain isEqualToString:ASAuthorizationErrorDomain] && error.code == ASAuthorizationErrorCanceled) {
        Finish(@"CANCEL apple", 3);
    }
    Finish(@"FAIL apple_provider", 1);
}

- (void)signInWithCredential:(FIRAuthCredential *)credential {
    if (!credential) {
        [self finishAttempt:@"FAIL firebase_credential_unavailable" code:1];
        return;
    }
    self.waitingForFirebase = YES;
    [self.auth signInWithCredential:credential completion:^(FIRAuthDataResult *result, NSError *error) {
        self.waitingForFirebase = NO;
        self.createdFirebaseUser = result.user;
        if (error || !self.createdFirebaseUser) {
            [self finishAttempt:@"FAIL firebase_credential_exchange" code:1];
            return;
        }
        [self finishAttempt:self.google ? @"PASS google_firebase_sign_in_and_sign_out"
                                        : @"PASS apple_firebase_sign_in_and_sign_out" code:0];
    }];
}

- (void)finishAttempt:(NSString *)status code:(int)code {
    BOOL firebaseClean = YES;
    BOOL googleClean = YES;
    if (self.createdFirebaseUser) {
        firebaseClean = !self.auth.userAccessGroup &&
                        OwnsSession(self.createdFirebaseUser, self.auth.currentUser) &&
                        [self.auth signOut:NULL] && self.auth.currentUser == nil;
    }
    if (self.createdGoogleUser) {
        googleClean = OwnsSession(self.createdGoogleUser, self.googleSignIn.currentUser);
        if (googleClean) {
            // The SDK's local signOut has no error return. Never disconnect or revoke the account.
            [self.googleSignIn signOut];
            googleClean = self.googleSignIn.currentUser == nil;
        }
    }
    if (!firebaseClean) Finish(@"FAIL firebase_probe_session_cleanup", 1);
    if (!googleClean) Finish(@"FAIL google_probe_session_cleanup", 1);
    Finish(status, code);
}
@end

static BOOL ValidLiveArguments(int argc, const char *argv[]) {
    if (argc < 3 || strcmp(argv[1], "--live") != 0) return NO;
    if (strcmp(argv[2], "apple") == 0) return argc == 3;
    return argc == 5 && strcmp(argv[2], "google") == 0 &&
           strcmp(argv[3], "--google-sdk-storage-unused") == 0 &&
           strcmp(argv[4], "--chrome-deviatech") == 0;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 2 && strcmp(argv[1], "--self-test") == 0) {
            if (!AuthSDKSurfaceAvailable()) Finish(@"FAIL linked_sdk_surface", 1);
            if (!RunPreflightSelfTests()) Finish(@"FAIL synthetic_preflight", 1);
            NSObject *newUser = [NSObject new];
            if (!OwnsSession(newUser, newUser) || OwnsSession(newUser, [NSObject new]) ||
                OwnsSession(nil, nil)) Finish(@"FAIL session_ownership", 1);
            Finish(@"PASS linked_sdk_surface, synthetic_preflight and session_ownership", 0);
        }
        BOOL checkOnly = argc == 3 && strcmp(argv[1], "--check") == 0;
        BOOL live = ValidLiveArguments(argc, argv);
        if ((!checkOnly && !live) || (strcmp(argv[2], "google") != 0 && strcmp(argv[2], "apple") != 0)) {
            Finish(@"USAGE --self-test | --check google|apple | --live apple | --live google --google-sdk-storage-unused --chrome-deviatech", 2);
        }

        BOOL google = strcmp(argv[2], "google") == 0;
        if (!AuthSDKSurfaceAvailable()) Finish(@"BLOCKED linked_sdk_surface", 1);
        NSString *blocker = CheckPreflight(NSBundle.mainBundle, google);
        if (blocker) Finish([@"BLOCKED " stringByAppendingString:blocker], 1);
        if (checkOnly) Finish(@"PASS preflight_only", 0);

        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        __attribute__((objc_precise_lifetime)) LoginProbe *probe = [LoginProbe new];
        probe.google = google;
        app.delegate = probe;
        [app run];
    }
    return 1;
}
