#include <cstdio>
#include "trace.hpp"

int main() {
    return std::fputs(traceSource, stdout) < 0;
}
