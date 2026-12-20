#import <AppKit/AppKit.h>

bool sg_startup_name(char *out, size_t capacity) {
    @autoreleasepool {
        NSURL *root = [NSURL fileURLWithPath:@"/" isDirectory:YES];
        NSString *name = nil;
        return [root getResourceValue:&name forKey:NSURLVolumeLocalizedNameKey error:nil]
            && name.length && [name getCString:out maxLength:capacity encoding:NSUTF8StringEncoding];
    }
}

// Return -1 on lookup failure so callers can fail closed.
int sg_package(const char *path) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithPath:@(path)];
        NSNumber *package = nil;
        if (![url getResourceValue:&package forKey:NSURLIsPackageKey error:nil]) return -1;
        return package.boolValue;
    }
}

int sg_running(const char *identifier) {
    @autoreleasepool {
        return [NSRunningApplication runningApplicationsWithBundleIdentifier:@(identifier)].count > 0;
    }
}

void sg_show_about(void) {
    NSBundle *bundle = NSBundle.mainBundle;
    NSMutableParagraphStyle *style = [NSMutableParagraphStyle new];
    style.alignment = NSTextAlignmentCenter;
    NSMutableAttributedString *credits = [[NSMutableAttributedString alloc]
        initWithString:@"Developed by Deviatech\ndeviatech.com"
        attributes:@{NSParagraphStyleAttributeName: style,
                     NSFontAttributeName: [NSFont systemFontOfSize:NSFont.smallSystemFontSize]}];
    [credits addAttribute:NSLinkAttributeName value:[NSURL URLWithString:@"https://deviatech.com/"]
                    range:[credits.string rangeOfString:@"deviatech.com"]];
    [NSApp orderFrontStandardAboutPanelWithOptions:@{
        NSAboutPanelOptionApplicationName: @"SpaceGlance",
        NSAboutPanelOptionApplicationIcon: NSApp.applicationIconImage,
        NSAboutPanelOptionApplicationVersion: [bundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"",
        NSAboutPanelOptionVersion: [bundle objectForInfoDictionaryKey:@"CFBundleVersion"] ?: @"",
        NSAboutPanelOptionCredits: credits
    }];
}

// Only the selected bundle reaches this helper. Return a bounded PNG thumbnail.
bool sg_app_icon(const char *path, char *out, size_t capacity) {
    @autoreleasepool {
        NSImage *icon = [NSWorkspace.sharedWorkspace iconForFile:@(path)];
        NSRect rect = NSMakeRect(0, 0, 80, 80);
        CGImageRef image = [icon CGImageForProposedRect:&rect context:nil hints:nil];
        if (!image) return false;
        NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:nil
            pixelsWide:80 pixelsHigh:80 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES
            isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        NSGraphicsContext *context = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
        if (!context) return false;
        CGContextDrawImage(context.CGContext, rect, image);
        NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        return [[png base64EncodedStringWithOptions:0] getCString:out maxLength:capacity encoding:NSASCIIStringEncoding];
    }
}

int sg_data_uuid(char *buffer, size_t capacity) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithPath:@"/System/Volumes/Data"];
        NSString *uuid = nil;
        return [url getResourceValue:&uuid forKey:NSURLVolumeUUIDStringKey error:nil]
            && [uuid getCString:buffer maxLength:capacity encoding:NSUTF8StringEncoding];
    }
}
