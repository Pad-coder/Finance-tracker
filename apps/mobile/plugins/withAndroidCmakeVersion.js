const { withProjectBuildGradle } = require("@expo/config-plugins");

const CMAKE_PIN_MARKER =
  "// RupeeLedger: pin CMake 3.31.6 (Ninja 1.12.1 with Windows long-path support)";

const CMAKE_PIN_BLOCK = `${CMAKE_PIN_MARKER}
gradle.beforeProject { proj ->
  ["com.android.application", "com.android.library"].each { pluginId ->
    proj.pluginManager.withPlugin(pluginId) {
      def androidComponents = proj.extensions.findByName("androidComponents")
      if (androidComponents != null) {
        androidComponents.finalizeDsl { ext ->
          if (proj.path == ":app" || ext.externalNativeBuild?.cmake?.path != null) {
            ext.externalNativeBuild.cmake.version = "3.31.6"
          }
        }
      }
    }
  }
}
`;

/**
 * Pins Android Gradle Plugin's CMake version to 3.31.6 (which bundles Ninja 1.12.1
 * with Windows long-path support) so deeply nested pnpm workspace native builds
 * do not fail under CMake 3.22.1 / Ninja 1.10.2's 260-character MAX_PATH limit.
 */
module.exports = function withAndroidCmakeVersion(config) {
  return withProjectBuildGradle(config, (mod) => {
    if (mod.modResults.language !== "groovy") {
      return mod;
    }

    let src = mod.modResults.contents;
    if (src.includes(CMAKE_PIN_MARKER)) {
      return mod;
    }

    const anchor = 'apply plugin: "expo-root-project"';
    if (src.includes(anchor)) {
      src = src.replace(anchor, `${CMAKE_PIN_BLOCK}\n${anchor}`);
    } else {
      src = `${CMAKE_PIN_BLOCK}\n${src}`;
    }
    mod.modResults.contents = src;
    return mod;
  });
};
