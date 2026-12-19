# The check's one entry point, kept as AGP keeps the app's own entry points.
-keep class com.getinfinitary.releasecheck.ReleaseBuildCheck { public static void main(java.lang.String[]); }
# Classes the app finds in android.jar and the Android platform; the JDK that stands in for them has none of them.
-dontwarn **
