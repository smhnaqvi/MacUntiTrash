#import "SDKSurface.h"
#import <objc/runtime.h>

BOOL AuthSDKSurfaceAvailable(void) {
    if (probe_sdk_linkage() != 15) return NO;
    return
        class_getInstanceMethod(FIROptions.class, @selector(initWithContentsOfFile:)) &&
        class_getClassMethod(FIRApp.class, @selector(configureWithName:options:)) &&
        class_getClassMethod(FIRApp.class, @selector(appNamed:)) &&
        class_getClassMethod(FIRAuth.class, @selector(authWithApp:)) &&
        class_getInstanceMethod(FIRAuth.class, @selector(currentUser)) &&
        class_getInstanceMethod(FIRAuth.class, @selector(userAccessGroup)) &&
        class_getInstanceMethod(FIRAuth.class, @selector(signOut:)) &&
        class_getInstanceMethod(FIRAuthDataResult.class, @selector(user)) &&
        class_getInstanceMethod(FIRAuth.class, @selector(addAuthStateDidChangeListener:)) &&
        class_getInstanceMethod(FIRAuth.class, @selector(removeAuthStateDidChangeListener:)) &&
        class_getInstanceMethod(FIRAuth.class, @selector(signInWithCredential:completion:)) &&
        class_getClassMethod(FIRGoogleAuthProvider.class, @selector(credentialWithIDToken:accessToken:)) &&
        class_getClassMethod(FIROAuthProvider.class, @selector(appleCredentialWithIDToken:rawNonce:fullName:)) &&
        class_getClassMethod(GIDSignIn.class, @selector(sharedInstance)) &&
        class_getInstanceMethod(GIDSignIn.class, @selector(currentUser)) &&
        class_getInstanceMethod(GIDSignIn.class, @selector(signOut)) &&
        class_getInstanceMethod(GIDSignIn.class, @selector(setConfiguration:)) &&
        class_getInstanceMethod(GIDConfiguration.class, @selector(initWithClientID:)) &&
        class_getInstanceMethod(GIDSignIn.class, @selector(signInWithPresentingWindow:completion:)) &&
        class_getInstanceMethod(GIDSignIn.class, @selector(handleURL:)) &&
        class_getInstanceMethod(GIDSignInResult.class, @selector(user)) &&
        class_getInstanceMethod(GIDGoogleUser.class, @selector(idToken)) &&
        class_getInstanceMethod(GIDGoogleUser.class, @selector(accessToken)) &&
        class_getInstanceMethod(GIDToken.class, @selector(tokenString));
}
