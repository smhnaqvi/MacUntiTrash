import FirebaseAuth
import FirebaseFirestore
import FirebaseRemoteConfig
import Foundation
import GoogleSignIn
import ObjectiveC

// Probe linked APIs before configuring Firebase or starting any account flow.
@_cdecl("probe_sdk_linkage")
public func probeSDKLinkage() -> UInt32 {
    var products: UInt32 = 0
    if class_getInstanceMethod(Auth.self, NSSelectorFromString("currentUser")) != nil {
        products |= 1
    }
    if class_getClassMethod(Firestore.self, NSSelectorFromString("firestore")) != nil {
        products |= 2
    }
    if class_getClassMethod(RemoteConfig.self, NSSelectorFromString("remoteConfig")) != nil {
        products |= 4
    }
    if class_getInstanceMethod(GIDSignIn.self, NSSelectorFromString("handleURL:")) != nil {
        products |= 8
    }
    return products
}
