#import <AppKit/AppKit.h>

// Public Objective-C entry points from Firebase 13.3.0 and Google Sign-In 10.1.0.
// The retained probe dylib exports these classes but does not include SDK headers.
@class FIRAuthCredential, FIRUser;

@interface FIRAuthDataResult : NSObject
@property (nonatomic, readonly) FIRUser *user;
@end

@interface FIROptions : NSObject
- (instancetype)initWithContentsOfFile:(NSString *)plistPath;
@end

@interface FIRApp : NSObject
+ (void)configureWithName:(NSString *)name options:(FIROptions *)options;
+ (FIRApp *)appNamed:(NSString *)name;
@end

@interface FIRAuth : NSObject
+ (FIRAuth *)authWithApp:(FIRApp *)app;
@property (nonatomic, readonly) FIRUser *currentUser;
@property (nonatomic, readonly) NSString *userAccessGroup;
- (id<NSObject>)addAuthStateDidChangeListener:(void (^)(FIRAuth *, NSObject *))listener;
- (void)removeAuthStateDidChangeListener:(id<NSObject>)listener;
- (void)signInWithCredential:(FIRAuthCredential *)credential
                  completion:(void (^)(FIRAuthDataResult *, NSError *))completion;
- (BOOL)signOut:(NSError **)error;
@end

@interface FIRGoogleAuthProvider : NSObject
+ (FIRAuthCredential *)credentialWithIDToken:(NSString *)idToken accessToken:(NSString *)accessToken;
@end

@interface FIROAuthProvider : NSObject
+ (FIRAuthCredential *)appleCredentialWithIDToken:(NSString *)idToken
                                        rawNonce:(NSString *)rawNonce
                                        fullName:(NSPersonNameComponents *)fullName;
@end

@interface GIDConfiguration : NSObject
- (instancetype)initWithClientID:(NSString *)clientID;
@end

@interface GIDToken : NSObject
@property (nonatomic, readonly) NSString *tokenString;
@end

@interface GIDGoogleUser : NSObject
@property (nonatomic, readonly) GIDToken *idToken;
@property (nonatomic, readonly) GIDToken *accessToken;
@end

@interface GIDSignInResult : NSObject
@property (nonatomic, readonly) GIDGoogleUser *user;
@end

@interface GIDSignIn : NSObject
@property (class, nonatomic, readonly) GIDSignIn *sharedInstance;
@property (nonatomic, strong) GIDConfiguration *configuration;
@property (nonatomic, readonly) GIDGoogleUser *currentUser;
- (void)signOut;
- (BOOL)handleURL:(NSURL *)url;
- (void)signInWithPresentingWindow:(NSWindow *)window
                        completion:(void (^)(GIDSignInResult *, NSError *))completion;
@end

extern NSErrorDomain const kGIDSignInErrorDomain;
extern uint32_t probe_sdk_linkage(void);
BOOL AuthSDKSurfaceAvailable(void);
